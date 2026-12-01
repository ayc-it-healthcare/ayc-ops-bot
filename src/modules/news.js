import cron from 'node-cron';
import Parser from 'rss-parser';
import { EmbedBuilder } from 'discord.js';
import { botLog, COLORS, truncate } from '../lib/log.js';

const parser = new Parser({
  timeout: 20_000,
  headers: { 'User-Agent': 'AYC-Discord-Bot/1.0 (+https://aycit.org)' },
});

const FEED_COLORS = { 'industry-news': COLORS.teal, 'drug-recalls': COLORS.coral, 'security-advisories': COLORS.amber };
const itemId = (item) => item.guid || item.id || item.link || item.title;
// Some feeds (Drug Topics, Pharmacy Times) double-wrap text in CDATA, which rss-parser leaves in.
export const clean = (s = '') => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/\s+/g, ' ').trim();
export const wanted = (feed, item) => {
  const text = `${clean(item.title)} ${clean(item.contentSnippet)}`;
  return (!feed.include || feed.include.test(text)) && !(feed.exclude && feed.exclude.test(text));
};
const failures = new Map(); // feed url -> consecutive failures

// Which items to post now: on a feed's first run only the newest few, so a new channel isn't
// flooded with its backlog; after that, everything unseen up to a cap.
export function selectNew(items, seen, { firstRun, firstRunItems, maxItemsPerPoll }) {
  const sorted = [...items].sort((a, b) => new Date(a.isoDate ?? 0) - new Date(b.isoDate ?? 0));
  const unseen = sorted.filter((i) => itemId(i) && !seen.has(itemId(i)));
  return { post: unseen.slice(-(firstRun ? firstRunItems : maxItemsPerPoll)), markSeen: unseen };
}

async function pollFeed(ctx, feed) {
  const parsed = await parser.parseURL(feed.url);
  const known = ctx.db.prepare('SELECT item_id FROM feed_items WHERE feed_url = ?').all(feed.url).map((r) => r.item_id);
  const firstRun = known.length === 0;
  const { post, markSeen } = selectNew(parsed.items ?? [], new Set(known), { ...ctx.config.news, firstRun });
  if (!markSeen.length) return;

  const channel = await ctx.channel(feed.channel);
  // A fresh database (new host, lost volume) shouldn't repost what's already in the channel.
  const alreadyPosted = new Set();
  if (firstRun) {
    const recent = await channel.messages.fetch({ limit: 100 }).catch(() => new Map());
    for (const m of recent.values()) for (const e of m.embeds) if (e.url) alreadyPosted.add(e.url);
  }
  for (const item of post) {
    if (alreadyPosted.has(item.link) || !wanted(feed, item)) continue;
    const embed = new EmbedBuilder()
      .setColor(FEED_COLORS[feed.channel] ?? COLORS.slate)
      .setAuthor({ name: feed.name })
      .setTitle(truncate(clean(item.title) || 'Untitled', 256))
      .setFooter({ text: feed.name });
    if (item.link?.startsWith('http')) embed.setURL(item.link);
    const snippet = clean(item.contentSnippet);
    if (snippet) embed.setDescription(truncate(snippet, 300));
    if (item.isoDate) embed.setTimestamp(new Date(item.isoDate));
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  }
  const insert = ctx.db.prepare('INSERT OR IGNORE INTO feed_items (feed_url, item_id) VALUES (?, ?)');
  ctx.db.transaction(() => markSeen.forEach((i) => insert.run(feed.url, itemId(i))))();
  // Keep the newest 1000 IDs per feed.
  ctx.db.prepare(`DELETE FROM feed_items WHERE feed_url = ? AND item_id NOT IN (
    SELECT item_id FROM feed_items WHERE feed_url = ? ORDER BY seen_at DESC LIMIT 1000)`).run(feed.url, feed.url);
}

async function pollAll(ctx) {
  for (const feed of ctx.config.news.feeds) {
    try {
      await pollFeed(ctx, feed);
      failures.delete(feed.url);
    } catch (err) {
      const n = (failures.get(feed.url) ?? 0) + 1;
      failures.set(feed.url, n);
      // Feeds hiccup; only report one that has failed for about an hour.
      if (n === 4) await botLog(ctx, `⚠️ News feed "${feed.name}" has failed 4 times in a row: ${err.message}`);
    }
  }
}

let task;
export default {
  name: 'news',
  commands: [],
  async init(ctx) {
    task = cron.schedule(`*/${ctx.config.news.everyMinutes} * * * *`, () => pollAll(ctx), { noOverlap: true });
    setTimeout(() => pollAll(ctx), 30_000);
  },
  stop() {
    task?.stop();
  },
};
