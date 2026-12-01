import { randomBytes } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import cron from 'node-cron';
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, embedLength, escapeMarkdown,
  FileUploadBuilder, LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import * as storage from '../lib/bucket.js';
import { audit, botLog, COLORS, truncate, ts } from '../lib/log.js';
import { remindOnce } from '../lib/reminders.js';
import { containsSensitive, redactSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { recordWellfound } from '../lib/wellfound.js';

// Watches the contact@aycit.org inbox over IMAP and posts each new email to Discord in full, with
// its attachments: in the inbox channel of every business-card alias it was sent to, and by
// `routes` (bot.config.js) when contact@ got it too or no alias did. Files too large for Discord
// go to a private bucket behind links that expire. Staff never need the mailbox password: they
// read mail here, answer with the Reply button and write new mail with /email, both sent from the
// alias over SMTP with a copy filed in Sent. The inbox is opened read-only (EXAMINE) and fetched
// with BODY.PEEK, so nothing is marked read in Spacemail.

let client = null;
let stopped = false;
let chain = Promise.resolve();
let pollTimer = null;
let reconnectTimer = null;
let cleanupTask = null;
let smtp = null;
let retryMs = 5_000;
let lastError = '';

const MiB = 1024 * 1024;
const DAY_MS = 86_400_000;
const user = () => process.env.SPACEMAIL_USER;
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

export function routeFor(routes, mail) {
  return routes.find((r) => (!r.from || r.from.test(mail.fromAddress))
    && (!r.subject || r.subject.test(mail.subject))
    && (!r.body || r.body.test(mail.text))) ?? null;
}

// The business-card addresses (morgan@, swe@ ...) are aliases of this one mailbox. Spacemail
// stamps a copy with X-Original-To, the address it was delivered for (Bcc included), but an email
// to several aliases can arrive as a single copy. So every alias in X-Original-To, To or Cc gets
// the email, and post() keeps later copies from posting it twice.
export function originalTo(headers) {
  return [...(headers?.toString() ?? '').matchAll(/^x-original-to:[ \t]*<?([^>\s]+)>?/gim)].map((m) => m[1].toLowerCase());
}

export function inboxesFor(inboxes = [], { originalTo: sentTo = [], to = [] }) {
  const addresses = new Set([...sentTo, ...to].map((a) => a.toLowerCase()));
  return inboxes.filter((b) => addresses.has(b.address));
}

// Discord's upload limit per file: 10 MiB, more on a server boosted to tier 2 or 3.
export const uploadLimit = (guild) => ({ 2: 50, 3: 100 }[guild?.premiumTier] ?? 10) * MiB;

const sizeOf = (bytes) => (bytes >= MiB ? `${(bytes / MiB).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const tidy = (text) => text.replace(/\r\n?/g, '\n').replace(/[ \t ]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

// Email text as it can safely sit in an embed: SSNs and card numbers redacted, and the sender's
// markdown shown as typed. Brackets are escaped too, so nobody can dress a link up as other text.
// Bare URLs are left alone so they stay clickable, and "> " quotes from replies show as quotes.
const URL_RE = /https?:\/\/[^\s<>[\]()"']+/g;
const escapeText = (s) => escapeMarkdown(s, { heading: true }).replace(/[[\]]/g, '\\$&');
export function bodyOf(text = '') {
  const clean = redactSensitive(tidy(text));
  let out = '';
  let at = 0;
  for (const m of clean.matchAll(URL_RE)) {
    out += escapeText(clean.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + escapeText(clean.slice(at));
}

// Puts as much of `body` in the embed as Discord allows, keeping room for a "Claimed by" field.
// Returns true when it had to cut, and the whole email goes along as email.txt.
const DESCRIPTION_MAX = 4096;
const CLAIM_ROOM = 100;
const CUT_NOTE = '\n\n*… the whole email is in email.txt*';
export function fitBody(embed, body) {
  const room = Math.min(DESCRIPTION_MAX, 6000 - CLAIM_ROOM - embedLength({ ...embed.data, description: '' }));
  if (body.length <= room) {
    if (body) embed.setDescription(body);
    return false;
  }
  embed.setDescription(`${body.slice(0, room - CUT_NOTE.length).replace(/\\+$/, '')}${CUT_NOTE}`);
  return true;
}

// The files a sender attached, named for Discord. Images that only illustrate the HTML
// (signature logos, tracking pixels) are left out.
const extOf = (type = '') => type.split('/')[1]?.split(/[;+]/)[0]?.trim() || 'bin';
export function filesOf(attachments = []) {
  const taken = new Set(['email.txt']);
  return attachments.filter((a) => !a.related).map((a, i) => {
    const given = (a.filename ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
    const base = given || `attachment-${i + 1}.${extOf(a.contentType)}`;
    const dot = base.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    taken.add(name.toLowerCase());
    return { name, content: a.content, size: a.content.length, contentType: a.contentType };
  });
}

// Messages of at most 10 files and `limit` bytes. Files over the limit can't be uploaded at all.
export function batches(files, limit, perMessage = 10) {
  const groups = [];
  for (const f of files.filter((x) => x.size <= limit)) {
    const last = groups.at(-1);
    if (last && last.length < perMessage && last.reduce((n, x) => n + x.size, 0) + f.size <= limit) last.push(f);
    else groups.push([f]);
  }
  return { groups, tooLarge: files.filter((f) => f.size > limit) };
}

// Attachment names from the IMAP body structure, for an email too large to download.
function attachmentsIn(node) {
  if (!node) return [];
  const named = node.dispositionParameters?.filename || node.parameters?.name;
  const isAttachment = node.disposition === 'attachment' || (named && node.disposition !== 'inline' && !node.type?.startsWith('multipart'));
  return [...(isAttachment ? [named || 'unnamed file'] : []), ...(node.childNodes ?? []).flatMap(attachmentsIn)];
}

// Files too large for Discord go to the bucket, once per email however many channels show it.
async function shareLarge(ctx, uid, files) {
  const bucket = ctx.bucket ?? storage;
  const days = Math.min(ctx.config.mail.linkDays, storage.MAX_DAYS);
  if (!files.length || !bucket.enabled()) return { links: [], unlinked: files };
  const links = [];
  const unlinked = [];
  for (const f of files) {
    try {
      const key = `mail/${uid}/${randomBytes(8).toString('hex')}/${f.name}`;
      links.push({ ...f, url: await bucket.share(key, f.content, { name: f.name, contentType: f.contentType, days }) });
    } catch (err) {
      unlinked.push(f);
      await botLog(ctx, `⚠️ Couldn't store ${f.name} from email #${uid} for a download link: ${err.message}`);
    }
  }
  return { links, unlinked, expires: new Date(Date.now() + days * DAY_MS) };
}

// "Large files" embeds, each within Discord's description limit (a presigned link is long).
function linkEmbeds(links, expires) {
  const note = `Too large for Discord. The links expire ${ts(expires, 'R')}.`;
  const groups = [];
  for (const line of links.map((f) => `📎 [${escapeText(f.name)}](${f.url}) · ${sizeOf(f.size)}`)) {
    const last = groups.at(-1);
    if (last && [...last, line, note].join('\n').length + 1 <= DESCRIPTION_MAX) last.push(line);
    else groups.push([line]);
  }
  return groups.map((g) => new EmbedBuilder().setColor(COLORS.teal).setTitle('Large files').setDescription(`${g.join('\n')}\n\n${note}`));
}

const addressList = (list = []) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
const toFile = (f) => new AttachmentBuilder(f.content, { name: f.name });

// A personal inbox has no Claim button: there is nobody else to claim it from.
const buttons = ({ claimedBy = null, claimable = true, reply = null } = {}) => {
  const parts = [
    ...(claimable ? [new ButtonBuilder().setCustomId('mail:claim').setEmoji('✋')
      .setLabel(claimedBy ? `Claimed by ${claimedBy}`.slice(0, 80) : 'Claim')
      .setStyle(claimedBy ? ButtonStyle.Secondary : ButtonStyle.Primary)] : []),
    ...(reply ? [new ButtonBuilder().setCustomId(`mail:reply:${reply.key}:${reply.alias}`).setEmoji('↩️')
      .setLabel('Reply').setStyle(ButtonStyle.Secondary)] : []),
  ];
  return parts.length ? [new ActionRowBuilder().addComponents(...parts)] : [];
};

export async function post(ctx, msg) {
  const cfg = ctx.config.mail;
  const env = msg.envelope ?? {};
  const from = env.from?.[0] ?? {};
  const fromAddress = (from.address ?? '').toLowerCase();
  const fromName = from.name || fromAddress || 'Unknown sender';
  const subject = env.subject || '(no subject)';
  let parsed = null;
  try {
    parsed = await simpleParser(msg.source ?? '');
  } catch {
    // Unparseable body: post headers only.
  }
  const text = parsed?.text || (parsed?.html ? parsed.html.replace(/<[^>]+>/g, ' ') : '');
  // Wellfound mail names the role an applicant applied for; the interviews module uses it.
  recordWellfound(ctx.db, { subject, fromAddress, fromName: from.name ?? '', text, date: msg.internalDate ?? env.date });

  // Each alias the email went to gets it in its own inbox. contact@ mail, and mail to none of
  // the aliases, follows `routes`.
  const sentTo = originalTo(msg.headers);
  const to = [...(env.to ?? []), ...(env.cc ?? [])].map((a) => (a.address ?? '').toLowerCase());
  const inboxes = inboxesFor(cfg.inboxes, { originalTo: sentTo, to });
  const viaRoutes = !inboxes.length || [...sentTo, ...to].includes(user()?.toLowerCase());
  const route = viaRoutes ? routeFor(cfg.routes, { fromAddress, subject, text }) : null;
  const targets = [
    ...inboxes.map((inbox) => ({ inbox, channel: inbox.channel })),
    ...(viaRoutes ? [{ route, channel: route?.channel ?? cfg.defaultChannel }] : []),
  ].filter((t, i, all) => all.findIndex((u) => u.channel === t.channel) === i);

  // An alert pings once, in the first channel people share. It never decides where mail goes.
  const alert = routeFor(cfg.alerts ?? [], { fromAddress, subject, text });
  const alerted = alert ? targets.find((t) => !t.inbox?.person) : null;

  // A route that hides an email (patient enquiries) hides it in every channel it lands in.
  const secret = route?.hideSubject ? route : null;
  const hidden = cfg.showBody === false || Boolean(secret || route?.hideBody);
  const body = hidden ? '' : bodyOf(text);
  const parsedFiles = msg.truncated ? [] : filesOf(parsed?.attachments);
  const notFetched = msg.truncated ? attachmentsIn(msg.bodyStructure) : [];
  const attached = hidden ? [] : parsedFiles;
  const limit = uploadLimit(ctx.guild);
  let shared = null;
  const share = () => (shared ??= shareLarge(ctx, msg.uid, batches(attached, limit).tooLarge));

  const emailTxt = () => ({
    name: 'email.txt',
    contentType: 'text/plain',
    content: Buffer.from([
      `From: ${addressList(env.from)}`, `To: ${addressList(env.to)}`, ...(env.cc?.length ? [`Cc: ${addressList(env.cc)}`] : []),
      `Date: ${new Date(msg.internalDate ?? env.date ?? Date.now()).toUTCString()}`, `Subject: ${subject}`, '', redactSensitive(tidy(text)), '',
    ].join('\n')),
    get size() { return this.content.length; },
  });

  // Reply sends to Reply-To, else From, from the alias the channel stands for. The details live in
  // the database under a random key, which the button carries.
  const replyTo = env.replyTo?.[0]?.address ? env.replyTo[0] : from;
  const canReply = !hidden && cfg.replies !== false && Boolean(replyTo.address) && !/no-?reply/i.test(replyTo.address);
  let replyKey = null;
  const replyFor = (target) => {
    if (!canReply) return null;
    if (!replyKey) {
      replyKey = randomBytes(6).toString('hex');
      ctx.db.kv.set(`mail:reply:${replyKey}`, {
        to: { name: replyTo.name ?? '', address: replyTo.address }, subject,
        messageId: env.messageId ?? parsed?.messageId ?? null, references: [].concat(parsed?.references ?? []),
      });
    }
    return { key: replyKey, alias: target.inbox?.address ?? user()?.toLowerCase() };
  };

  const attachmentNote = ({ links, unlinked }) => {
    const ask = `Ask whoever manages ${user()} to forward ${notFetched.length + unlinked.length === 1 ? 'it' : 'them'}.`;
    if (hidden) {
      const n = parsedFiles.length + notFetched.length;
      return n ? `${n}, kept out of Discord` : '';
    }
    return [
      notFetched.length ? `${notFetched.join(', ')}: the email is ${sizeOf(msg.size ?? 0)}, too large to fetch. ${ask}` : '',
      links.length ? `${links.length} too large for Discord, linked below` : '',
      unlinked.length ? `${unlinked.map((f) => `${f.name} (${sizeOf(f.size)})`).join(', ')}: too large for Discord. ${ask}` : '',
    ].filter(Boolean).join('\n');
  };

  const embedFor = ({ inbox, route: r }, note) => {
    const embed = new EmbedBuilder()
      .setColor(COLORS.teal)
      .setTimestamp(msg.internalDate ?? env.date ?? new Date())
      .setFooter({ text: `${inbox ? `${inbox.address} → ` : ''}${user()} · #${msg.uid}` });
    if (secret) {
      embed.setAuthor({ name: 'aycit.org contact form' })
        .setTitle(secret.label)
        .setDescription(`Patient details stay out of Discord. Whoever manages ${user()} reads it in webmail.`);
    } else {
      const fromLine = `${fromName}${fromName !== fromAddress && fromAddress ? ` <${fromAddress}>` : ''}`;
      embed.setAuthor({ name: truncate(r?.label ?? fromLine, 256) }).setTitle(truncate(redactSensitive(subject), 256));
      if (r?.label) embed.addFields({ name: 'From', value: truncate(escapeMarkdown(fromLine), 1024), inline: true });
      const rt = env.replyTo?.[0];
      if (rt?.address && rt.address.toLowerCase() !== fromAddress) {
        embed.addFields({ name: 'Reply to', value: truncate(escapeMarkdown(`${rt.name ? `${rt.name} ` : ''}<${rt.address}>`), 1024), inline: true });
      }
    }
    if (note) embed.addFields({ name: 'Attachments', value: truncate(note, 1024), inline: false });
    return embed;
  };

  // Spacemail may deliver one copy per alias. Keying each post on the Message-ID means a later
  // copy only reaches channels the email hasn't been posted in yet.
  const id = env.messageId || `${fromAddress}|${subject}|${env.date ?? msg.internalDate}`;
  const failed = [];
  for (const target of targets) {
    const person = target.inbox?.person ? ctx.layout.people.find((p) => p.key === target.inbox.person) : null;
    const ping = person ?? (target === alerted ? ctx.layout.people.find((p) => p.key === alert.person) : null);
    await remindOnce(ctx, `mail:${id}:${target.channel}`, async () => {
      const channel = await ctx.channel(target.channel);
      const { links, unlinked, expires } = await share();
      const embed = embedFor(target, attachmentNote({ links, unlinked }));
      const cut = !hidden && fitBody(embed, body);
      const [first = [], ...rest] = batches([...(cut ? [emailTxt()] : []), ...attached], limit).groups;
      // The server only notifies on mentions, so a personal inbox pings its owner.
      await channel.send({
        ...(ping ? { content: `<@${ping.discordId}>${target === alerted ? ` ${alert.label}` : ''}` } : {}),
        embeds: [embed],
        components: buttons({ claimable: !person, reply: replyFor(target) }),
        files: first.map(toFile),
        allowedMentions: ping ? { users: [ping.discordId] } : { parse: [] },
      });
      for (const group of rest) await channel.send({ files: group.map(toFile), allowedMentions: { parse: [] } });
      for (const e of linkEmbeds(links, expires)) await channel.send({ embeds: [e], allowedMentions: { parse: [] } });
    }).catch((err) => failed.push(`#${target.channel}: ${err.message}`));
  }
  if (failed.length) throw new Error(failed.join('; '));
}

async function check(ctx) {
  if (!client?.usable) return;
  const cap = ctx.config.mail.maxDownloadMB * MiB;
  const state = ctx.db.kv.get('mail:state');
  const found = [];
  const query = { uid: true, envelope: true, bodyStructure: true, internalDate: true, size: true, headers: ['x-original-to'] };
  // "N:*" always returns the newest message even when it's older than N, hence the filter.
  for await (const msg of client.fetch(`${state.lastUid + 1}:*`, query, { uid: true })) {
    if (msg.uid > state.lastUid) found.push(msg);
  }
  // One email's source at a time, so a backlog of large attachments never sits in memory at once.
  // A failed download throws before lastUid moves, so the next check tries that email again.
  for (const msg of found.sort((a, b) => a.uid - b.uid)) {
    const truncated = msg.size > cap;
    const full = await client.fetchOne(String(msg.uid), { source: truncated ? { start: 0, maxLength: 200_000 } : true }, { uid: true });
    if (full) {
      try {
        await post(ctx, { ...msg, source: full.source, truncated });
      } catch (err) {
        await botLog(ctx, `⚠️ Couldn't post email #${msg.uid}: ${err.message}`);
      }
    }
    state.lastUid = msg.uid;
    ctx.db.kv.set('mail:state', state);
  }
}

// The Wellfound applicants already in the mailbox, learned once (new ones come through post()).
async function backfillWellfound(ctx) {
  const uids = new Set();
  for (const query of [{ subject: 'is interested in' }, { subject: 'Next Steps' }, { from: 'remail.wellfound.com', subject: 'and ayc it healthcare' }]) {
    for (const uid of (await client.search(query, { uid: true })) || []) uids.add(uid);
  }
  if (!uids.size) return;
  let found = 0;
  const query = { envelope: true, internalDate: true, source: { start: 0, maxLength: 200_000 } };
  for await (const msg of client.fetch([...uids], query, { uid: true })) {
    const from = msg.envelope?.from?.[0] ?? {};
    let text = '';
    try {
      const parsed = await simpleParser(msg.source);
      text = parsed.text || (parsed.html ? parsed.html.replace(/<[^>]+>/g, ' ') : '');
    } catch {
      // Unparseable body: the subject may still be enough.
    }
    const mail = { subject: msg.envelope?.subject ?? '', fromAddress: (from.address ?? '').toLowerCase(), fromName: from.name ?? '', text, date: msg.internalDate };
    if (recordWellfound(ctx.db, mail)) found++;
  }
  await botLog(ctx, `🧭 Learned ${found} Wellfound applications from past mail, so interviews can go to each track's lead.`);
}

// One check at a time; IMAP events and the fallback poll can overlap.
const queueCheck = (ctx) => {
  chain = chain.then(() => check(ctx)).catch((e) => console.error(`mail check: ${e.message}`));
  return chain;
};

function scheduleReconnect(ctx) {
  if (stopped || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect(ctx);
  }, retryMs);
  retryMs = Math.min(retryMs * 2, 5 * 60_000);
}

async function connect(ctx) {
  const cfg = ctx.config.mail;
  try {
    client = new ImapFlow({
      host: cfg.host, port: cfg.port, secure: true,
      auth: { user: user(), pass: process.env.SPACEMAIL_PASSWORD },
      logger: false,
    });
    client.on('error', (err) => console.error(`IMAP: ${err.message}`));
    client.on('close', () => scheduleReconnect(ctx));
    client.on('exists', () => queueCheck(ctx));
    await client.connect();
    const box = await client.mailboxOpen(cfg.mailbox, { readOnly: true });

    const state = ctx.db.kv.get('mail:state');
    if (!state || state.uidValidity !== String(box.uidValidity)) {
      // First run (or the mailbox was rebuilt): start with new mail only, no backlog.
      ctx.db.kv.set('mail:state', { uidValidity: String(box.uidValidity), lastUid: Math.max(0, Number(box.uidNext) - 1) });
      await botLog(ctx, `📬 Watching ${user()}. Mail that arrives from now on will be posted.`);
    } else if (lastError) {
      await botLog(ctx, `📬 Reconnected to ${user()}.`);
    }
    retryMs = 5_000;
    lastError = '';
    // Awaited, so on the first start the applicants are known before the interviews module
    // (initialized after this one) assigns anything. Retried on the next connect if it fails.
    chain = chain.then(() => remindOnce(ctx, 'wellfound:backfill', () => backfillWellfound(ctx)))
      .catch((e) => botLog(ctx, `⚠️ Couldn't read past Wellfound mail: ${e.message}`));
    await chain;
    queueCheck(ctx);
  } catch (err) {
    // Log each distinct failure once, not every retry.
    if (err.message !== lastError) {
      lastError = err.message;
      const hint = err.authenticationFailed ? ' Check SPACEMAIL_USER and SPACEMAIL_PASSWORD.' : '';
      await botLog(ctx, `⚠️ Can't reach ${user()} over IMAP: ${err.message}.${hint} Retrying.`);
    }
    client?.close();
    scheduleReconnect(ctx);
  }
}

async function claim(interaction, ctx) {
  const embed = EmbedBuilder.from(interaction.message.embeds[0]);
  const fields = [...(embed.data.fields ?? [])];
  const i = fields.findIndex((f) => f.name === 'Claimed by');
  const mine = `<@${interaction.user.id}>`;
  if (i >= 0 && !fields[i].value.startsWith(mine)) {
    return interaction.reply({ content: `Already claimed by ${fields[i].value}.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
  let claimedBy = null;
  if (i >= 0) {
    fields.splice(i, 1);
    embed.setColor(COLORS.teal);
  } else {
    fields.push({ name: 'Claimed by', value: `${mine} ${ts(new Date(), 'R')}`, inline: false });
    embed.setColor(COLORS.green);
    claimedBy = interaction.member.displayName;
  }
  embed.setFields(fields);
  // Keep the post's Reply button, if it has one.
  const replyId = (interaction.message.components ?? []).flatMap((row) => row.components ?? [])
    .find((c) => c.customId?.startsWith('mail:reply:'))?.customId;
  const [, , key, alias] = replyId?.split(':') ?? [];
  return interaction.update({ embeds: [embed], components: buttons({ claimedBy, reply: replyId ? { key, alias } : null }) });
}

// Who may send as an address (Reply and /email): a personal inbox's owner alone, and for the
// rest, anyone who can see the channel its mail lands in (contact@ lands in mail.defaultChannel).
// The server owner sees every channel but still can't send as someone's personal address.
const ownerOf = (ctx, address) => {
  const inbox = ctx.config.mail.inboxes.find((b) => b.address === address);
  return inbox?.person ? ctx.layout.people.find((p) => p.key === inbox.person) : null;
};
const channelOf = (cfg, address) => cfg.inboxes.find((b) => b.address === address)?.channel
  ?? (address === user()?.toLowerCase() ? cfg.defaultChannel : null);
const sendingAddresses = (cfg) => [user()?.toLowerCase(), ...cfg.inboxes.map((b) => b.address)].filter(Boolean);

async function canSendAs(ctx, member, address) {
  const cfg = ctx.config.mail;
  if (cfg.replies === false || !sendingAddresses(cfg).includes(address)) return false;
  const inbox = cfg.inboxes.find((b) => b.address === address);
  if (inbox?.person) return ownerOf(ctx, address)?.discordId === member.id;
  const channel = await ctx.channel(channelOf(cfg, address)).catch(() => null);
  return Boolean(channel?.permissionsFor?.(member)?.has(PermissionFlagsBits.ViewChannel));
}

function cantSendAs(ctx, address) {
  const cfg = ctx.config.mail;
  if (cfg.replies === false) return 'Sending email from Discord is turned off.';
  if (!sendingAddresses(cfg).includes(address)) return `${address} isn't one of our addresses. Pick one from the list.`;
  const owner = ownerOf(ctx, address);
  if (owner) return `Only ${owner.name} can send from ${address}.`;
  return `Only people who can see #${channelOf(cfg, address)} can send from ${address}.`;
}

const CANT_REPLY = 'This email can\'t be answered from Discord. Whoever manages the mailbox can reply in webmail.';

async function openReply(interaction, ctx, [key, alias]) {
  const original = ctx.db.kv.get(`mail:reply:${key}`);
  if (!original) return interaction.reply(ephemeral(CANT_REPLY));
  if (!(await canSendAs(ctx, interaction.member, alias))) return interaction.reply(ephemeral(cantSendAs(ctx, alias)));
  return interaction.showModal(new ModalBuilder().setCustomId(`mail:replyform:${key}:${alias}`)
    .setTitle(truncate(`Reply as ${alias}`, 45)).addLabelComponents(
      new LabelBuilder().setLabel(truncate(`Message to ${original.to.address}`, 45))
        .setDescription('Sent as an email from this inbox. Never include SSNs, card numbers or patient details.')
        .setTextInputComponent(textInput('message', TextInputStyle.Paragraph, 4000)),
    ));
}

const textInput = (id, style, max, required = true) => new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required);

// From (and Reply-To) for mail sent as `address`, in the owner's name for a personal inbox.
// Without `sendAsAlias` (if Spacemail refuses an alias as From), mail comes from the mailbox
// itself with the alias as Reply-To.
function sender(cfg, address, person) {
  const mailbox = user()?.toLowerCase();
  const name = person?.name ?? cfg.fromName;
  if (cfg.sendAsAlias !== false) return { from: { name, address } };
  return { from: { name, address: mailbox }, ...(address !== mailbox ? { replyTo: address } : {}) };
}
const signed = (cfg, text, signer) => `${text}\n\n--\n${signer}\n${cfg.fromName}`;

// The reply as nodemailer takes it. It threads under the original in the recipient's mail app.
export function composeReply(cfg, { original, alias, person, signer, text }) {
  const references = [...(original.references ?? []), original.messageId].filter(Boolean);
  return {
    ...sender(cfg, alias, person),
    to: original.to,
    subject: /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`,
    ...(original.messageId ? { inReplyTo: original.messageId } : {}),
    ...(references.length ? { references } : {}),
    text: signed(cfg, text, signer),
  };
}

// A new email from /email.
export function composeNew(cfg, { address, person, signer, to, cc = [], subject, text, attachments = [] }) {
  return {
    ...sender(cfg, address, person),
    to, ...(cc.length ? { cc } : {}),
    subject,
    text: signed(cfg, text, signer),
    ...(attachments.length ? { attachments } : {}),
  };
}

// Addresses typed into /email, split on commas, semicolons or new lines outside quotes.
// "Name <a@b.com>" works.
const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
export function parseRecipients(text = '') {
  const found = (text.match(/(?:"[^"]*"|[^,;\n"])+/g) ?? []).map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = p.match(/^(.*?)\s*<([^<>]+)>$/);
    return m ? { name: m[1].replace(/^"|"$/g, '').trim(), address: m[2].trim() } : { name: '', address: p };
  });
  return {
    valid: found.filter((a) => EMAIL_RE.test(a.address)).map((a) => ({ ...a, address: a.address.toLowerCase() })),
    invalid: found.filter((a) => !EMAIL_RE.test(a.address)).map((a) => a.address),
  };
}

// Sends `mail` and files a copy in Sent, as webmail would.
async function deliver(ctx, mail, recipients) {
  const raw = await new MailComposer(mail).compile().build();
  await transport(ctx).sendMail({ envelope: { from: mail.from.address, to: recipients }, raw });
  if (!ctx.mailTransport) {
    await saveToSent(raw).catch((err) => botLog(ctx, `⚠️ Sent an email from ${mail.from.address} but couldn't file it in Sent: ${err.message}`));
  }
}

// Keeps what someone wrote when sending fails, so they can paste it into a new try.
const withDraft = (problem, text) => `${problem}\nYour message, to try again:\n>>> ${truncate(text, 1900 - problem.length)}`;

function transport(ctx) {
  if (ctx.mailTransport) return ctx.mailTransport;
  const cfg = ctx.config.mail;
  smtp ??= nodemailer.createTransport({
    host: cfg.smtpHost, port: cfg.smtpPort, secure: cfg.smtpPort === 465,
    auth: { user: user(), pass: process.env.SPACEMAIL_PASSWORD },
  });
  return smtp;
}

// SMTP doesn't keep a copy, so the reply is filed in Sent like one written in webmail.
async function saveToSent(raw) {
  if (!client?.usable) throw new Error('not connected to IMAP');
  const sent = (await client.list()).find((b) => b.specialUse === '\\Sent')?.path ?? 'Sent';
  await client.append(sent, raw, ['\\Seen']);
}

async function sendReply(interaction, ctx, [key, alias]) {
  const cfg = ctx.config.mail;
  const text = interaction.fields.getTextInputValue('message').trim();
  if (containsSensitive(text)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  const original = ctx.db.kv.get(`mail:reply:${key}`);
  if (!original) return interaction.reply(ephemeral(withDraft(CANT_REPLY, text)));
  if (!(await canSendAs(ctx, interaction.member, alias))) return interaction.reply(ephemeral(withDraft(cantSendAs(ctx, alias), text)));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const person = ownerOf(ctx, alias);
  const mail = composeReply(cfg, { original, alias, person, signer: person?.name ?? interaction.member.displayName, text });
  try {
    await deliver(ctx, mail, [original.to.address]);
  } catch (err) {
    await botLog(ctx, `⚠️ Reply from ${alias} to ${original.to.address} failed: ${err.message}`);
    return interaction.editReply(withDraft(`Couldn't send it (${err.message}). Nothing went out.`, text));
  }

  const who = interaction.member.displayName;
  await interaction.channel.send({
    embeds: [new EmbedBuilder().setColor(COLORS.green)
      .setAuthor({ name: truncate(`↩️ ${who} replied as ${alias}`, 256) })
      .setDescription(truncate(bodyOf(text), DESCRIPTION_MAX))
      .setFooter({ text: truncate(`To ${original.to.address} · ${mail.subject}`, 2048) })
      .setTimestamp()],
    ...(interaction.message ? { reply: { messageReference: interaction.message.id, failIfNotExists: false } } : {}),
    allowedMentions: { parse: [], repliedUser: false },
  });
  await audit(ctx, {
    title: '↩️ Email reply sent',
    fields: [{ name: 'From', value: alias }, { name: 'To', value: original.to.address }, { name: 'Subject', value: mail.subject }],
    user: interaction.user,
  });
  return interaction.editReply(`Sent to ${original.to.address}.`);
}

// /email: a form for a new email from `address`.
const MAX_RECIPIENTS = 20;
const composeModal = (cfg, address) => new ModalBuilder().setCustomId(`mail:composeform:${address}`)
  .setTitle(truncate(`Email from ${address}`, 45)).addLabelComponents(
    new LabelBuilder().setLabel('To').setDescription('Separate several addresses with commas.')
      .setTextInputComponent(textInput('to', TextInputStyle.Short, 1000)),
    new LabelBuilder().setLabel('Cc').setTextInputComponent(textInput('cc', TextInputStyle.Short, 1000, false)),
    new LabelBuilder().setLabel('Subject').setTextInputComponent(textInput('subject', TextInputStyle.Short, 200)),
    new LabelBuilder().setLabel('Message').setDescription('Never include SSNs, card numbers or patient details.')
      .setTextInputComponent(textInput('message', TextInputStyle.Paragraph, 4000)),
    new LabelBuilder().setLabel('Attachments').setDescription(`Optional: up to 10 files, ${cfg.maxSendMB} MB in all.`)
      .setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(10).setRequired(false)),
  );

async function sendNew(interaction, ctx, [address]) {
  const cfg = ctx.config.mail;
  const field = (id) => interaction.fields.getTextInputValue(id)?.trim() ?? '';
  const subject = field('subject');
  const text = field('message');
  const draft = `Subject: ${subject}\n\n${text}`;
  if (containsSensitive(`${subject}\n${text}`)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  if (!(await canSendAs(ctx, interaction.member, address))) return interaction.reply(ephemeral(withDraft(cantSendAs(ctx, address), draft)));

  const to = parseRecipients(field('to'));
  const cc = parseRecipients(field('cc'));
  const seen = new Set();
  const once = (list) => list.filter((a) => !seen.has(a.address) && seen.add(a.address));
  const toList = once(to.valid);
  const ccList = once(cc.valid);
  const invalid = [...to.invalid, ...cc.invalid];
  const uploads = [...(interaction.fields.getUploadedFiles('files', false)?.values() ?? [])];
  const total = uploads.reduce((n, f) => n + f.size, 0);
  let problem = null;
  if (invalid.length) problem = `${invalid.join(', ')}: not an email address.`;
  else if (!toList.length) problem = 'Add at least one address in To.';
  else if (seen.size > MAX_RECIPIENTS) problem = `That's ${seen.size} recipients. The most is ${MAX_RECIPIENTS}.`;
  else if (total > cfg.maxSendMB * MiB) problem = `The attachments come to ${sizeOf(total)}. The most is ${cfg.maxSendMB} MB.`;
  if (problem) return interaction.reply(ephemeral(withDraft(problem, draft)));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const person = ownerOf(ctx, address);
  const recipients = [...seen];
  try {
    const attachments = await Promise.all(uploads.map(async (f) => {
      const res = await fetch(f.url);
      if (!res.ok) throw new Error(`couldn't download ${f.name} from Discord (${res.status})`);
      return { filename: f.name, content: Buffer.from(await res.arrayBuffer()), ...(f.contentType ? { contentType: f.contentType } : {}) };
    }));
    const mail = composeNew(cfg, { address, person, signer: person?.name ?? interaction.member.displayName, to: toList, cc: ccList, subject, text, attachments });
    await deliver(ctx, mail, recipients);
  } catch (err) {
    await botLog(ctx, `⚠️ Email from ${address} to ${recipients.join(', ')} failed: ${err.message}`);
    return interaction.editReply(withDraft(`Couldn't send it (${err.message}). Nothing went out.`, draft));
  }

  // The address's inbox channel shows what went out from it, as it shows replies under incoming mail.
  try {
    const list = (l) => truncate(escapeMarkdown(addressList(l)), 1024);
    const embed = new EmbedBuilder().setColor(COLORS.blue)
      .setAuthor({ name: truncate(`📤 ${interaction.member.displayName} emailed from ${address}`, 256) })
      .setTitle(truncate(subject, 256))
      .addFields(
        { name: 'To', value: list(toList), inline: true },
        ...(ccList.length ? [{ name: 'Cc', value: list(ccList), inline: true }] : []),
        ...(uploads.length ? [{ name: 'Attachments', value: truncate(uploads.map((f) => `${f.name} (${sizeOf(f.size)})`).join(', '), 1024) }] : []),
      )
      .setTimestamp();
    const cut = fitBody(embed, bodyOf(text));
    const channel = await ctx.channel(channelOf(cfg, address));
    await channel.send({
      embeds: [embed],
      files: cut ? [new AttachmentBuilder(Buffer.from(text), { name: 'email.txt' })] : [],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    await botLog(ctx, `⚠️ Sent an email from ${address} but couldn't show it in its inbox channel: ${err.message}`);
  }
  await audit(ctx, {
    title: '📤 Email sent',
    fields: [{ name: 'From', value: address }, { name: 'To', value: recipients.join(', ') }, { name: 'Subject', value: subject }],
    user: interaction.user,
  });
  return interaction.editReply(`Sent to ${recipients.join(', ')}.`);
}

// Large files' links have expired by now; delete the files.
async function clearExpiredFiles(ctx) {
  try {
    const n = await storage.deleteOlderThan(Math.min(ctx.config.mail.linkDays, storage.MAX_DAYS));
    if (n) console.log(`mail: deleted ${n} expired attachment file(s) from the bucket`);
  } catch (err) {
    await botLog(ctx, `⚠️ Couldn't delete expired email attachments from the bucket: ${err.message}`);
  }
}

export default {
  name: 'mail',
  commands: [
    new SlashCommandBuilder().setName('email').setDescription('Write a new email from an aycit.org address you look after')
      .addStringOption((o) => o.setName('from').setDescription('The address it comes from').setRequired(true).setAutocomplete(true).setMaxLength(100))
      .toJSON(),
  ],

  async command(interaction, ctx) {
    if (!user() || !process.env.SPACEMAIL_PASSWORD) return interaction.reply(ephemeral('Email is off: the bot has no mailbox login.'));
    const address = interaction.options.getString('from').trim().toLowerCase();
    if (!(await canSendAs(ctx, interaction.member, address))) return interaction.reply(ephemeral(cantSendAs(ctx, address)));
    return interaction.showModal(composeModal(ctx.config.mail, address));
  },

  // Only the addresses this person may send from.
  async autocomplete(interaction, ctx) {
    const typed = interaction.options.getFocused().trim().toLowerCase();
    const mine = [];
    for (const a of sendingAddresses(ctx.config.mail)) if (await canSendAs(ctx, interaction.member, a)) mine.push(a);
    return interaction.respond(mine.filter((a) => a.includes(typed)).slice(0, 25).map((a) => ({ name: a, value: a })));
  },

  async init(ctx) {
    if (!user() || !process.env.SPACEMAIL_PASSWORD) {
      await botLog(ctx, 'ℹ️ Email alerts are off: set SPACEMAIL_USER and SPACEMAIL_PASSWORD to turn them on.');
      return;
    }
    stopped = false;
    if (storage.enabled()) {
      cleanupTask = cron.schedule('15 4 * * *', () => clearExpiredFiles(ctx), { timezone: ctx.config.timezone });
    } else {
      await botLog(ctx, 'ℹ️ Email attachments too large for Discord will be listed, not linked: set the MAIL_BUCKET_* variables to turn on download links.');
    }
    await connect(ctx);
    pollTimer = setInterval(() => queueCheck(ctx), ctx.config.mail.pollMinutes * 60_000);
  },

  async component(interaction, ctx, action, args) {
    if (action === 'claim') return claim(interaction, ctx);
    if (action === 'reply') return openReply(interaction, ctx, args);
    if (action === 'replyform') return sendReply(interaction, ctx, args);
    if (action === 'composeform') return sendNew(interaction, ctx, args);
  },

  async stop() {
    stopped = true;
    clearInterval(pollTimer);
    clearTimeout(reconnectTimer);
    cleanupTask?.stop();
    smtp?.close();
    await client?.logout().catch(() => {});
  },
};
