import { writeFileSync } from 'node:fs';
import {
  ActionRowBuilder, AutoModerationActionType, AutoModerationRuleEventType,
  AutoModerationRuleTriggerType, ButtonBuilder, ButtonStyle, GuildDefaultMessageNotifications,
  GuildExplicitContentFilter, GuildVerificationLevel,
} from 'discord.js';
import { readContent } from './layout.js';
import { pinQuietly } from '../lib/log.js';

const REASON = 'AYC setup (config/server.config.js)';
export const WEBHOOKS_URL = new URL('../../webhooks.local.json', import.meta.url);

// Each step reports what it would change and, unless ctx.dry, changes it.
// ctx: { guild, client, layout, map, ids: { roles, channels }, dry, log }

export async function syncSettings(ctx) {
  const { guild, layout, dry } = ctx;
  const s = layout.serverSettings;
  const want = {
    verificationLevel: GuildVerificationLevel[s.verificationLevel],
    defaultMessageNotifications: GuildDefaultMessageNotifications[s.defaultMessageNotifications],
    explicitContentFilter: GuildExplicitContentFilter[s.explicitContentFilter],
  };
  const changes = Object.entries(want).filter(([k, v]) => guild[k] !== v).map(([k]) => k);
  const systemOff = s.systemChannel === null && guild.systemChannelId !== null;
  if (systemOff) changes.push('systemChannel');
  if (changes.length && !dry) await guild.edit({ ...want, ...(systemOff ? { systemChannel: null } : {}), reason: REASON });
  return changes.map((c) => `~ server    ${c}`);
}

export async function syncOwnerRole(ctx) {
  const { guild, ids, dry } = ctx;
  const owner = await guild.fetchOwner();
  const roleId = ids.roles.owner;
  if (roleId && owner.roles.cache.has(roleId)) return [];
  if (!dry) await owner.roles.add(roleId, REASON);
  return [`+ member    give ${owner.user.username} the Owner role`];
}

export async function syncAutomod(ctx) {
  const { guild, layout, map, ids, dry } = ctx;
  const lines = [];
  const rules = await guild.autoModerationRules.fetch();
  for (const r of layout.automod) {
    const existing = rules.get(map.automod[r.key]) ?? rules.find((x) => x.name === r.name);
    const alertId = ids.channels[r.alertChannel];
    if (!alertId) {
      lines.push(`+ automod   ${r.name} (after #${r.alertChannel} exists)`);
      continue;
    }
    const actions = [
      { type: AutoModerationActionType.BlockMessage, metadata: { customMessage: r.blockMessage } },
      { type: AutoModerationActionType.SendAlertMessage, metadata: { channel: alertId } },
    ];
    if (!existing) {
      lines.push(`+ automod   ${r.name}`);
      if (!dry) {
        const rule = await guild.autoModerationRules.create({
          name: r.name,
          eventType: AutoModerationRuleEventType.MessageSend,
          triggerType: AutoModerationRuleTriggerType.Keyword,
          triggerMetadata: { regexPatterns: r.regexPatterns },
          actions, enabled: true, reason: REASON,
        });
        map.automod[r.key] = rule.id;
      }
      continue;
    }
    map.automod[r.key] = existing.id;
    const block = existing.actions.find((x) => x.type === AutoModerationActionType.BlockMessage);
    const alert = existing.actions.find((x) => x.type === AutoModerationActionType.SendAlertMessage);
    const same = existing.enabled
      && existing.name === r.name
      && JSON.stringify(existing.triggerMetadata.regexPatterns) === JSON.stringify(r.regexPatterns)
      && block?.metadata.customMessage === r.blockMessage
      && alert?.metadata.channelId === alertId;
    if (same) continue;
    lines.push(`~ automod   ${r.name}`);
    if (!dry) {
      await existing.edit({
        name: r.name, triggerMetadata: { regexPatterns: r.regexPatterns }, actions, enabled: true, reason: REASON,
      });
    }
  }
  return lines;
}

export async function syncWebhooks(ctx) {
  const { guild, client, layout, map, ids, dry } = ctx;
  const lines = [];
  const urls = {};
  for (const w of layout.webhooks) {
    const channelId = ids.channels[w.channel];
    if (!channelId) {
      lines.push(`+ webhook   ${w.name} in #${w.channel}`);
      continue;
    }
    const channel = await guild.channels.fetch(channelId);
    const hooks = await channel.fetchWebhooks();
    let hook = hooks.get(map.webhooks[w.key])
      ?? hooks.find((h) => h.name === w.name && h.owner?.id === client.user.id);
    if (!hook) {
      lines.push(`+ webhook   ${w.name} in #${w.channel}`);
      if (dry) continue;
      hook = await channel.createWebhook({ name: w.name, reason: REASON });
    }
    map.webhooks[w.key] = hook.id;
    urls[w.key] = { channel: `#${w.channel}`, name: w.name, url: hook.url };
  }
  if (!dry && Object.keys(urls).length) {
    writeFileSync(WEBHOOKS_URL, `${JSON.stringify(urls, null, 2)}\n`);
  }
  return lines;
}

// {#channel-key} -> channel mention, {@role-key} -> role mention.
export function renderContent(text, ids, layout) {
  const channelName = (key) => layout.categories.flatMap((c) => c.channels).find((c) => c.key === key)?.name ?? key;
  const roleName = (key) => layout.roles.find((r) => r.key === key)?.name ?? key;
  return text
    .replace(/\{#([a-z0-9-]+)\}/g, (_, k) => (ids.channels[k] ? `<#${ids.channels[k]}>` : `#${channelName(k)}`))
    .replace(/\{@([a-z0-9-]+)\}/g, (_, k) => (ids.roles[k] ? `<@&${ids.roles[k]}>` : `@${roleName(k)}`));
}

const buttonRow = (b) => [
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(b.customId).setLabel(b.label).setStyle(ButtonStyle[b.style]).setEmoji(b.emoji),
  ),
];
const buttonsOf = (msg) => msg.components.flatMap((row) => row.components.map((c) => `${c.customId}|${c.label}`));

export async function syncContent(ctx) {
  const { guild, layout, map, ids, dry } = ctx;
  const lines = [];
  for (const c of layout.content) {
    const channelId = ids.channels[c.channel];
    if (!channelId) {
      lines.push(`+ message   ${c.file} in #${c.channel}`);
      continue;
    }
    const text = renderContent(readContent(c.file), ids, layout);
    const components = c.button ? buttonRow(c.button) : [];
    const channel = await guild.channels.fetch(channelId);
    const saved = map.messages[c.key];
    const msg = saved?.channelId === channelId
      ? await channel.messages.fetch(saved.messageId).catch(() => null)
      : null;

    if (!msg) {
      lines.push(`+ message   ${c.file} in #${c.channel}`);
      if (dry) continue;
      const sent = await channel.send({ content: text, components, allowedMentions: { parse: [] } });
      if (c.pin) await pinQuietly(sent, REASON);
      map.messages[c.key] = { channelId, messageId: sent.id };
      continue;
    }
    const wantButtons = c.button ? [`${c.button.customId}|${c.button.label}`] : [];
    if (msg.content !== text || buttonsOf(msg).join() !== wantButtons.join()) {
      lines.push(`~ message   ${c.file} in #${c.channel}`);
      if (!dry) await msg.edit({ content: text, components, allowedMentions: { parse: [] } });
    }
    if (c.pin && !msg.pinned) {
      lines.push(`~ pin       ${c.file} in #${c.channel}`);
      if (!dry) await pinQuietly(msg, REASON);
    }
  }
  return lines;
}
