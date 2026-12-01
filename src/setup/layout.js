import { existsSync, readFileSync } from 'node:fs';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { validateCalendar } from '../lib/calendar.js';
import { bits, CATEGORY_DEFAULTS, LEVELS, mergeAccess, overwritesFor } from '../lib/permissions.js';

export const CONTENT_DIR = new URL('../../config/content/', import.meta.url);

export const CHANNEL_TYPES = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  forum: ChannelType.GuildForum,
};

// The config, flattened into what the server should look like. Overwrites are keyed by role key
// ('everyone', 'bot', or a key from `roles`) or '@' + a key from `people`; IDs are resolved only
// when applying.
export function buildDesired(layout) {
  const roles = layout.roles.map((r) => ({
    key: r.key,
    name: r.name,
    color: r.color ?? 0,
    hoist: Boolean(r.hoist),
    mentionable: Boolean(r.mentionable),
    permissions: bits(r.permissions),
  }));

  const categories = [];
  const channels = [];
  for (const cat of layout.categories) {
    const catAccess = mergeAccess(CATEGORY_DEFAULTS, cat.access);
    categories.push({ key: cat.key, name: cat.name, overwrites: overwritesFor(catAccess) });
    for (const ch of cat.channels) {
      const type = ch.type ?? 'text';
      channels.push({
        key: ch.key,
        name: ch.name,
        type: CHANNEL_TYPES[type],
        kind: type,
        parentKey: cat.key,
        topic: type === 'voice' ? null : (ch.topic ?? null),
        overwrites: overwritesFor(mergeAccess(catAccess, ch.access)),
      });
    }
  }

  const people = (layout.people ?? []).map((p) => ({ key: p.key, name: p.name, id: p.discordId }));
  return { roles, everyonePermissions: bits(layout.everyonePermissions), categories, channels, people };
}

// Everything the bot must hold server-wide: Discord only lets it grant, allow or deny
// permissions it has itself.
export function requiredBotPermissions(layout) {
  let need = bits([
    P.ViewChannel, P.ManageRoles, P.ManageChannels, P.ManageWebhooks, P.ManageGuild,
    P.ManageNicknames, P.KickMembers, P.CreateInstantInvite, P.ChangeNickname,
  ]);
  need |= bits(layout.everyonePermissions);
  for (const r of layout.roles) need |= bits(r.permissions);
  for (const level of Object.values(LEVELS)) need |= bits(level.allow) | bits(level.deny);
  return need;
}

export function readContent(file) {
  // Normalise Windows line endings so re-runs compare equal to what Discord stored.
  return readFileSync(new URL(file, CONTENT_DIR), 'utf8').replace(/\r\n/g, '\n').trim();
}

// Catch config mistakes before touching Discord. Returns a list of problems (empty = valid).
export function validateLayout(layout) {
  const problems = [];
  const roleKeys = new Set();
  for (const r of layout.roles) {
    if (['everyone', 'bot'].includes(r.key)) problems.push(`Role key "${r.key}" is reserved`);
    if (roleKeys.has(r.key)) problems.push(`Duplicate role key "${r.key}"`);
    roleKeys.add(r.key);
    if (r.name.length > 100) problems.push(`Role name too long: ${r.name}`);
  }
  const personKeys = new Set();
  for (const p of layout.people ?? []) {
    if (personKeys.has(p.key)) problems.push(`Duplicate person key "${p.key}"`);
    personKeys.add(p.key);
    if (!/^\d{17,20}$/.test(p.discordId ?? '')) problems.push(`Person "${p.key}": discordId must be a Discord user ID`);
  }
  const accessKeys = new Set([...roleKeys, 'everyone', 'bot', ...[...personKeys].map((k) => `@${k}`)]);

  const checkAccess = (where, access = {}) => {
    for (const [key, level] of Object.entries(access)) {
      if (!accessKeys.has(key)) problems.push(`${where}: unknown ${key.startsWith('@') ? 'person' : 'role'} "${key}"`);
      if (level !== 'none' && !LEVELS[level]) problems.push(`${where}: unknown level "${level}"`);
    }
  };

  const catKeys = new Set();
  const chanKeys = new Set();
  const namesByType = new Map();
  for (const cat of layout.categories) {
    if (catKeys.has(cat.key)) problems.push(`Duplicate category key "${cat.key}"`);
    catKeys.add(cat.key);
    checkAccess(`Category ${cat.key}`, cat.access);
    for (const ch of cat.channels) {
      const type = ch.type ?? 'text';
      if (!(type in CHANNEL_TYPES)) problems.push(`#${ch.key}: unknown type "${type}"`);
      if (chanKeys.has(ch.key)) problems.push(`Duplicate channel key "${ch.key}"`);
      chanKeys.add(ch.key);
      // Discord lowercases text channel names; keeping them lowercase keeps setup idempotent.
      if (type !== 'voice' && !/^[a-z0-9_-]{1,100}$/.test(ch.name)) {
        problems.push(`#${ch.key}: text/forum names must be lowercase letters, digits, - or _ ("${ch.name}")`);
      }
      const sameType = `${type}:${ch.name}`;
      if (namesByType.has(sameType)) problems.push(`Two ${type} channels named "${ch.name}"`);
      namesByType.set(sameType, ch.key);
      if ((ch.topic ?? '').length > 1024) problems.push(`#${ch.key}: topic over 1024 characters`);
      checkAccess(`#${ch.key}`, ch.access);
    }
  }

  for (const d of layout.departments) {
    if (!roleKeys.has(d.roleKey)) problems.push(`Department "${d.label}": unknown role "${d.roleKey}"`);
  }
  for (const w of layout.webhooks) {
    if (!chanKeys.has(w.channel)) problems.push(`Webhook "${w.key}": unknown channel "${w.channel}"`);
  }
  for (const a of layout.automod) {
    if (!chanKeys.has(a.alertChannel)) problems.push(`AutoMod "${a.key}": unknown channel "${a.alertChannel}"`);
    if (a.regexPatterns.length > 10) problems.push(`AutoMod "${a.key}": at most 10 patterns`);
    if (a.blockMessage.length > 150) problems.push(`AutoMod "${a.key}": block message over 150 characters`);
  }
  for (const c of layout.content) {
    if (!chanKeys.has(c.channel)) problems.push(`Content "${c.key}": unknown channel "${c.channel}"`);
    if (!existsSync(new URL(c.file, CONTENT_DIR))) {
      problems.push(`Content "${c.key}": missing file config/content/${c.file}`);
    } else if (readContent(c.file).length > 2000) {
      problems.push(`Content "${c.key}": config/content/${c.file} is over Discord's 2000-character limit`);
    }
  }
  return problems;
}

// Bot settings reference channels and roles by key; check them against the layout.
export function validateBotConfig(botConfig, layout) {
  const problems = [];
  const roleKeys = new Set(layout.roles.map((r) => r.key));
  const chanKeys = new Set(layout.categories.flatMap((c) => c.channels.map((ch) => ch.key)));
  const role = (where, key) => { if (!roleKeys.has(key)) problems.push(`${where}: unknown role "${key}"`); };
  const chan = (where, key) => { if (!chanKeys.has(key)) problems.push(`${where}: unknown channel "${key}"`); };

  botConfig.onboarding.approverRoles.forEach((k) => role('onboarding.approverRoles', k));
  botConfig.payroll.financeRoles.forEach((k) => role('payroll.financeRoles', k));
  botConfig.payroll.timesheetRoles.forEach((k) => role('payroll.timesheetRoles', k));
  chan('mail.defaultChannel', botConfig.mail.defaultChannel);
  botConfig.mail.routes.forEach((r, i) => chan(`mail.routes[${i}]`, r.channel));
  const personKeys = new Set((layout.people ?? []).map((p) => p.key));
  const addresses = new Set();
  for (const box of botConfig.mail.inboxes ?? []) {
    const where = `mail.inboxes ${box.address}`;
    if (!/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(box.address)) problems.push(`${where}: address must be a lowercase email address`);
    if (addresses.has(box.address)) problems.push(`${where}: listed twice`);
    addresses.add(box.address);
    chan(where, box.channel);
    if (box.person && !personKeys.has(box.person)) problems.push(`${where}: unknown person "${box.person}"`);
  }
  for (const a of botConfig.mail.alerts ?? []) {
    if (!personKeys.has(a.person)) problems.push(`mail.alerts: unknown person "${a.person}"`);
  }
  botConfig.news.feeds.forEach((f) => chan(`news feed ${f.name}`, f.channel));
  if (!['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(botConfig.payroll.frequency)) {
    problems.push(`payroll.frequency must be weekly, biweekly, semimonthly or monthly`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(botConfig.payroll.anchorPeriodStart)) {
    problems.push('payroll.anchorPeriodStart must be YYYY-MM-DD');
  }

  problems.push(...validateCalendar(botConfig.calendar, chanKeys, roleKeys));
  chan('clients.channel', botConfig.clients.channel);
  role('clients.role', botConfig.clients.role);
  botConfig.clients.managerRoles.forEach((k) => role('clients.managerRoles', k));
  chan('backup.channel', botConfig.backup.channel);
  if (!Number.isInteger(botConfig.backup.keep) || botConfig.backup.keep < 1) problems.push('backup.keep must be at least 1');
  role('liaison role', 'liaison');
  botConfig.liaison.managerRoles.forEach((k) => role('liaison.managerRoles', k));
  botConfig.liaison.eligibleRoles.forEach((k) => role('liaison.eligibleRoles', k));
  const { interviews } = botConfig;
  chan('interviews.channel', interviews.channel);
  interviews.managerRoles.forEach((k) => role('interviews.managerRoles', k));
  if (!interviews.interviewers.length) problems.push('interviews.interviewers: list at least one');
  for (const i of interviews.interviewers) {
    if (!personKeys.has(i.person)) problems.push(`interviews.interviewers: unknown person "${i.person}"`);
  }
  for (const t of interviews.tracks ?? []) {
    if (!personKeys.has(t.person)) problems.push(`interviews.tracks ${t.label}: unknown person "${t.person}"`);
    if (!(t.role instanceof RegExp)) problems.push(`interviews.tracks ${t.label}: role must be a regex`);
  }
  for (const r of interviews.laterRounds ?? []) {
    if (!personKeys.has(r.person)) problems.push(`interviews.laterRounds ${r.label}: unknown person "${r.person}"`);
  }
  for (const f of interviews.fixed ?? []) {
    if (!personKeys.has(f.person)) problems.push(`interviews.fixed ${f.date}: unknown person "${f.person}"`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) problems.push(`interviews.fixed: date "${f.date}" must be YYYY-MM-DD`);
  }
  if (!interviews.rescheduleNote?.includes('{link}')) problems.push('interviews.rescheduleNote must include {link}');
  const ping = interviews.pingMinutesBefore;
  if (!Number.isInteger(ping) || ping < 1 || ping > 1440) problems.push('interviews.pingMinutesBefore must be 1-1440');
  const { hours } = botConfig;
  chan('hours.hrChannel', hours.hrChannel);
  role('hours.hrRole', hours.hrRole);
  for (const key of ['roles', 'excludeRoles', 'viewerRoles']) hours[key].forEach((k) => role(`hours.${key}`, k));
  if (!hours.roles.length) problems.push('hours.roles: list at least one');
  if (!Number.isInteger(hours.promptWeekday) || hours.promptWeekday < 0 || hours.promptWeekday > 6) problems.push('hours.promptWeekday must be 0-6 (0 = Sunday)');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hours.time)) problems.push("hours.time must be 'HH:MM' (24-hour)");
  if (!Number.isInteger(hours.hrAfterDays) || hours.hrAfterDays < 1 || hours.hrAfterDays > 6) problems.push('hours.hrAfterDays must be 1-6');
  if (!(hours.maxHours > 0 && hours.maxHours <= 168)) problems.push('hours.maxHours must be 1-168');
  chan('tickets.channel', botConfig.tickets.channel);
  if (!botConfig.tickets.handlers.length) problems.push('tickets.handlers: list at least one');
  for (const key of botConfig.tickets.handlers) {
    if (!personKeys.has(key)) problems.push(`tickets.handlers: unknown person "${key}"`);
  }
  if (!/^https:\/\/(www\.)?when2meet\.com\/\?\d+-\w+$/.test(interviews.when2meetUrl)) problems.push('interviews.when2meetUrl must be a when2meet event link');
  for (const [where, hour] of [['clients.reminderHour', botConfig.clients.reminderHour], ['backup.hour', botConfig.backup.hour], ['interviews.syncHour', interviews.syncHour]]) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) problems.push(`${where} must be 0-23`);
  }
  return problems;
}
