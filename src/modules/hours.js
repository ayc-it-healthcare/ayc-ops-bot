// Weekly hours check-in. Every Friday at 5 PM Pacific the bot DMs each team member (Employee or
// Contractor, not Leadership) a button that opens a short form: hours this week, what they worked
// on, and anything blocking them. Two days later HR gets the list of who hasn't answered in
// #hr-team, so they can reach out. Separate from /timesheet, which is for paid pay periods.
import cron from 'node-cron';
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, LabelBuilder, MessageFlags,
  ModalBuilder, SlashCommandBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { botLog, COLORS, truncate } from '../lib/log.js';
import { remindOnce } from '../lib/reminders.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { addDays, todayIn } from '../lib/schedule.js';
import {
  fieldList, fmtHours, isDate, moments, parseHours, promptWeek, toCsv, weekOf, weekRange,
} from '../lib/hours.js';

const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, ...extra });
const weekOption = (o) => o.setName('week').setDescription('Any day in the week, YYYY-MM-DD (default: the week last asked about)').setMinLength(10).setMaxLength(10);

const commands = [
  new SlashCommandBuilder().setName('hours').setDescription('Weekly hours check-in')
    .addSubcommand((s) => s.setName('log').setDescription('Log or update your hours for a week')
      .addStringOption((o) => o.setName('week').setDescription('Which week (default: the one you were last asked about)')
        .addChoices({ name: 'This week', value: 'this' }, { name: 'Last week', value: 'last' })))
    .addSubcommand((s) => s.setName('mine').setDescription('Your recent weekly hours'))
    .addSubcommand((s) => s.setName('status').setDescription('HR: who has logged hours for a week').addStringOption(weekOption))
    .addSubcommand((s) => s.setName('export').setDescription('HR: download a week\'s hours and tasks as CSV').addStringOption(weekOption))
    .addSubcommand((s) => s.setName('preview').setDescription('HR: send yourself the weekly DM to try it')),
].map((c) => c.toJSON());

const cfgOf = (ctx) => ctx.config.hours;
const today = (ctx, now = new Date()) => todayIn(ctx.config.timezone, now);
const currentWeek = (ctx, now) => promptWeek(today(ctx, now), cfgOf(ctx));

const isViewer = (ctx, member) => ctx.isStaff(member, cfgOf(ctx).viewerRoles);
// Anyone onboarded can log, Leadership included; only the `roles` minus `excludeRoles` are asked.
const canLog = (ctx, member) => ctx.hasRole(member, ...cfgOf(ctx).roles, ...cfgOf(ctx).excludeRoles) || isViewer(ctx, member);
const isAsked = (ctx, member) => !member.user.bot && ctx.hasRole(member, ...cfgOf(ctx).roles) && !ctx.hasRole(member, ...cfgOf(ctx).excludeRoles);

// In a DM there is no interaction.member, so look the person up in the server.
const memberOf = (ctx, interaction) => interaction.member ?? ctx.guild.members.fetch(interaction.user.id).catch(() => null);

const logFor = (ctx, userId, week) => ctx.db.prepare('SELECT * FROM hour_logs WHERE user_id = ? AND week_start = ?').get(userId, week);
const promptedFor = (ctx, week) => ctx.db.prepare('SELECT * FROM hour_prompts WHERE week_start = ? ORDER BY display_name').all(week);
const logsFor = (ctx, week) => ctx.db.prepare('SELECT * FROM hour_logs WHERE week_start = ? ORDER BY display_name').all(week);
const wasPrompted = (ctx, week) => !!ctx.db.prepare('SELECT 1 FROM sent_reminders WHERE key = ?').get(`hours-prompt:${week}`);
const summaryPosted = (ctx, week) => !!ctx.db.prepare('SELECT 1 FROM sent_reminders WHERE key = ?').get(`hours-hr:${week}`);

// ---- The DM

export function promptMessage(week, log, { reminder = false } = {}) {
  const embed = new EmbedBuilder()
    .setTitle(`🕒 Weekly hours · ${weekRange(week)}`)
    .setColor(log ? COLORS.green : reminder ? COLORS.amber : COLORS.teal)
    .setDescription(log
      ? `✅ Logged **${fmtHours(log.hours)} h**. Press **Update** if you need to change it.`
      : [
        reminder ? 'Reminder: HR hasn\'t seen your hours for this week yet.' : 'Time for your weekly check-in.',
        'How many hours did you put in for AYC IT Healthcare this week, and what did you work on? It takes a minute.',
        '',
        'Keep it to the work: no patient names or other PHI. You can also use `/hours log` in the server.',
      ].join('\n'));
  const button = new ButtonBuilder().setCustomId(`hours:open:${week}`)
    .setLabel(log ? 'Update' : 'Log my hours').setEmoji(log ? '✏️' : '🕒')
    .setStyle(log ? ButtonStyle.Secondary : ButtonStyle.Primary);
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)] };
}

export function hoursModal(ctx, week, log) {
  const input = (id, { value, required = true, min, max, style = TextInputStyle.Short, placeholder } = {}) => {
    const t = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max);
    if (min) t.setMinLength(min);
    if (placeholder) t.setPlaceholder(placeholder);
    if (value) t.setValue(value);
    return t;
  };
  return new ModalBuilder().setCustomId(`hours:submit:${week}`).setTitle('Weekly hours').addLabelComponents(
    new LabelBuilder().setLabel('Hours this week').setDescription(`${weekRange(week)}. A number, e.g. 12 or 7.5`)
      .setTextInputComponent(input('hours', { max: 5, placeholder: '12', value: log ? fmtHours(log.hours) : undefined })),
    new LabelBuilder().setLabel('What did you work on?').setDescription('A few lines on your tasks. No patient names or PHI.')
      .setTextInputComponent(input('tasks', { min: 10, max: 1000, style: TextInputStyle.Paragraph, value: log?.tasks })),
    new LabelBuilder().setLabel('Anything blocking you?').setDescription('Optional: anything HR or your lead should know')
      .setTextInputComponent(input('blockers', { required: false, max: 500, style: TextInputStyle.Paragraph, value: log?.blockers ?? undefined })),
  );
}

// ---- Who has and hasn't logged

function summaryOf(ctx, week) {
  const prompted = promptedFor(ctx, week);
  const logs = logsFor(ctx, week);
  const logged = new Set(logs.map((l) => l.user_id));
  const missing = prompted.filter((p) => !logged.has(p.user_id));
  return {
    prompted, logs, missing,
    open: missing.filter((p) => p.dm_ok),
    closed: missing.filter((p) => !p.dm_ok),
    answered: prompted.length - missing.length,
    total: logs.reduce((sum, l) => sum + l.hours, 0),
  };
}

function summaryEmbed(ctx, week, s) {
  const embed = new EmbedBuilder()
    .setTitle(`🕒 Weekly hours · ${weekRange(week)}`)
    .setColor(s.missing.length ? COLORS.amber : COLORS.green)
    .setDescription(s.prompted.length
      ? `**${s.answered} of ${s.prompted.length}** logged · ${fmtHours(s.total)} h in all`
      : `Nobody has been asked about this week yet. The DMs go out on the prompt day; ${s.logs.length} logged so far.`);
  if (s.prompted.length) {
    embed.addFields({ name: `Not logged (${s.open.length})`, value: fieldList(s.open.map((p) => `<@${p.user_id}>`), 'Nobody 🎉') });
  }
  if (s.closed.length) {
    embed.addFields({ name: `DMs closed (${s.closed.length}): reach them directly`, value: fieldList(s.closed.map((p) => `<@${p.user_id}>`)) });
  }
  const blocked = s.logs.filter((l) => l.blockers);
  if (blocked.length) {
    embed.addFields({ name: `Blockers raised (${blocked.length})`, value: fieldList(blocked.map((l) => `**${l.display_name}**: ${truncate(l.blockers.replace(/\s+/g, ' '), 180)}`)) });
  }
  embed.addFields({ name: `Logged (${s.logs.length})`, value: fieldList(s.logs.map((l) => `${l.display_name}: ${fmtHours(l.hours)} h`)) });
  return embed.setFooter({ text: 'Tasks and blockers in full: the CSV, or /hours export' });
}

async function csvFile(ctx, week) {
  const members = await ctx.guild.members.fetch().catch(() => new Map());
  const department = (id) => {
    const m = members.get(id);
    if (!m) return 'not in the server';
    return ctx.layout.departments.filter((d) => d.roleKey !== 'leadership' && ctx.hasRole(m, d.roleKey)).map((d) => d.label).join(' / ');
  };
  const prompted = new Map(promptedFor(ctx, week).map((p) => [p.user_id, p]));
  const logs = logsFor(ctx, week);
  const rows = [
    ...logs.map((l) => [l.display_name, l.user_id, department(l.user_id), week, l.hours, l.tasks, l.blockers, l.submitted_at]),
    ...[...prompted.values()].filter((p) => !logs.some((l) => l.user_id === p.user_id))
      .map((p) => [p.display_name, p.user_id, department(p.user_id), week, '', p.dm_ok ? 'NOT LOGGED' : 'NOT LOGGED (DMs closed)', '', '']),
  ];
  const csv = toCsv(['name', 'discord_id', 'department', 'week_start', 'hours', 'tasks', 'blockers', 'submitted_at_utc'], rows);
  return new AttachmentBuilder(Buffer.from(csv), { name: `hours-${week}.csv` });
}

// ---- Scheduled work

async function sendPrompts(ctx, week) {
  const members = await ctx.guild.members.fetch();
  const already = new Set(promptedFor(ctx, week).map((p) => p.user_id));
  const record = ctx.db.prepare('INSERT OR IGNORE INTO hour_prompts (user_id, week_start, display_name, dm_ok) VALUES (?, ?, ?, ?)');
  let asked = 0;
  let closed = 0;
  for (const member of members.values()) {
    if (!isAsked(ctx, member) || already.has(member.id)) continue;
    const log = logFor(ctx, member.id, week);
    // Someone who logged early isn't asked again, but still counts as asked.
    const ok = log ? true : await member.send(promptMessage(week, null)).then(() => true, () => false);
    record.run(member.id, week, member.displayName, ok ? 1 : 0);
    asked++;
    if (!ok) closed++;
  }
  await botLog(ctx, `🕒 Weekly hours: asked ${asked} ${asked === 1 ? 'person' : 'people'} about ${weekRange(week)}${closed ? ` (${closed} with DMs closed)` : ''}.`);
}

async function postSummary(ctx, week) {
  const cfg = cfgOf(ctx);
  const s = summaryOf(ctx, week);
  const roleId = ctx.ids.role(cfg.hrRole);
  const channel = await ctx.channel(cfg.hrChannel);
  const follow = s.missing.length
    ? ` Please check in with the ${s.missing.length} who haven't, and see what's happening.`
    : ' Everyone has logged. 🎉';
  await channel.send({
    content: `${roleId ? `<@&${roleId}> ` : ''}Weekly hours for **${weekRange(week)}**: ${s.answered} of ${s.prompted.length} logged.${follow}`,
    embeds: [summaryEmbed(ctx, week, s)],
    files: [await csvFile(ctx, week)],
    components: s.open.length ? [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`hours:remind:${week}`).setLabel(`DM a reminder to the ${s.open.length} missing`).setEmoji('🔔').setStyle(ButtonStyle.Secondary),
    )] : [],
    allowedMentions: { roles: roleId ? [roleId] : [] },
  });
}

// Runs every few minutes. Each week's DMs go out once from the prompt time, and HR's follow-up
// once from hrAt, even across restarts. A follow-up is only posted for weeks that were asked about,
// so a bot deployed mid-week doesn't report on a week nobody was asked about.
export async function weeklyCheck(ctx, now = new Date()) {
  const cfg = cfgOf(ctx);
  const tz = ctx.config.timezone;
  const week = currentWeek(ctx, now);
  const { promptAt, hrAt } = moments(week, cfg, tz);
  if (now >= promptAt && now < hrAt) await remindOnce(ctx, `hours-prompt:${week}`, () => sendPrompts(ctx, week));
  for (const w of [addDays(week, -7), week]) {
    if (now >= moments(w, cfg, tz).hrAt && wasPrompted(ctx, w)) await remindOnce(ctx, `hours-hr:${w}`, () => postSummary(ctx, w));
  }
}

// ---- Buttons and the form

async function openForm(interaction, ctx, week, now = new Date()) {
  if (!isDate(week)) return interaction.reply(ephemeral('That button is out of date. Use `/hours log` in the server.'));
  const member = await memberOf(ctx, interaction);
  if (!member) return interaction.reply(ephemeral('You\'re not in the AYC IT Healthcare server any more, so there\'s nothing to log.'));
  if (!canLog(ctx, member)) return interaction.reply(ephemeral('Hours are for onboarded team members. Finish onboarding first.'));
  if (week > weekOf(today(ctx, now))) return interaction.reply(ephemeral('That week hasn\'t started yet.'));
  return interaction.showModal(hoursModal(ctx, week, logFor(ctx, interaction.user.id, week)));
}

export async function submitForm(interaction, ctx, week, now = new Date()) {
  const cfg = cfgOf(ctx);
  if (!isDate(week) || week > weekOf(today(ctx, now))) return interaction.reply(ephemeral('That week isn\'t one you can log yet.'));
  const member = await memberOf(ctx, interaction);
  if (!member || !canLog(ctx, member)) return interaction.reply(ephemeral('Hours are for onboarded team members.'));

  const f = interaction.fields;
  const raw = f.getTextInputValue('hours').trim();
  const hours = parseHours(raw, cfg.maxHours);
  if (hours === null) return interaction.reply(ephemeral(`"${raw}" isn't a number of hours between 0 and ${cfg.maxHours}. Use digits, like 12 or 7.5.`));
  const tasks = f.getTextInputValue('tasks').trim();
  const blockers = (f.getTextInputValue('blockers') ?? '').trim();
  if (tasks.length < 10) return interaction.reply(ephemeral('Add a line or two about what you worked on.'));
  if (containsSensitive(tasks) || containsSensitive(blockers)) return interaction.reply(ephemeral(SENSITIVE_WARNING));

  const before = logFor(ctx, interaction.user.id, week);
  ctx.db.prepare(`
    INSERT INTO hour_logs (user_id, week_start, display_name, hours, tasks, blockers)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, week_start) DO UPDATE SET
      display_name = excluded.display_name, hours = excluded.hours, tasks = excluded.tasks,
      blockers = excluded.blockers, submitted_at = datetime('now')`)
    .run(interaction.user.id, week, member.displayName, hours, tasks, blockers || null);
  const log = logFor(ctx, interaction.user.id, week);

  if (interaction.isFromMessage?.()) await interaction.update(promptMessage(week, log));
  else await interaction.reply(ephemeral(`${before ? 'Updated' : 'Logged'}: ${fmtHours(hours)} h for ${weekRange(week)}. Thanks!`));

  // HR already has this person on their follow-up list, so tell them it's handled.
  const prompted = ctx.db.prepare('SELECT 1 FROM hour_prompts WHERE user_id = ? AND week_start = ?').get(interaction.user.id, week);
  if (!before && prompted && summaryPosted(ctx, week)) {
    const channel = await ctx.channel(cfg.hrChannel);
    await channel.send({
      content: `🕒 Late entry: <@${interaction.user.id}> logged ${fmtHours(hours)} h for ${weekRange(week)}${blockers ? ' and raised a blocker (see `/hours status`)' : ''}.`,
      allowedMentions: { parse: [] },
    });
  }
}

async function remindMissing(interaction, ctx, week, now = new Date()) {
  if (!isDate(week)) return interaction.reply(ephemeral('That button is out of date.'));
  const member = await memberOf(ctx, interaction);
  if (!member || !isViewer(ctx, member)) return interaction.reply(ephemeral('Only HR and Leadership can send reminders.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const s = summaryOf(ctx, week);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const p of s.missing) {
    // At most one reminder per person per day, however often the button is pressed.
    if (!ctx.db.once(`hours-remind:${week}:${p.user_id}:${today(ctx, now)}`)) { skipped++; continue; }
    const target = await ctx.guild.members.fetch(p.user_id).catch(() => null);
    const ok = target ? await target.send(promptMessage(week, null, { reminder: true })).then(() => true, () => false) : false;
    if (ok) sent++; else failed++;
  }
  const parts = [`🔔 Reminded ${sent} ${sent === 1 ? 'person' : 'people'}.`];
  if (failed) parts.push(`${failed} couldn't be reached by DM (closed DMs or left the server): contact them directly.`);
  if (skipped) parts.push(`${skipped} already got a reminder today.`);
  if (!s.missing.length) parts.push('Nobody is missing any more.');
  return interaction.editReply(parts.join(' '));
}

// ---- /hours

function weekFromOption(ctx, value) {
  if (!value) return { week: currentWeek(ctx) };
  if (!isDate(value)) return { error: 'Use the format YYYY-MM-DD.' };
  return { week: weekOf(value) };
}

async function command(interaction, ctx) {
  const sub = interaction.options.getSubcommand();
  const member = interaction.member;

  if (sub === 'log') {
    const choice = interaction.options.getString('week');
    const thisWeek = weekOf(today(ctx));
    const week = choice === 'this' ? thisWeek : choice === 'last' ? addDays(thisWeek, -7) : currentWeek(ctx);
    return openForm(interaction, ctx, week);
  }
  if (sub === 'mine') {
    const rows = ctx.db.prepare('SELECT * FROM hour_logs WHERE user_id = ? ORDER BY week_start DESC LIMIT 6').all(interaction.user.id);
    if (!rows.length) return interaction.reply(ephemeral('No hours logged yet. Use `/hours log`, or the button in the Friday DM.'));
    return interaction.reply(ephemeral(`Your recent weeks:\n${rows.map((r) => `• **${weekRange(r.week_start)}**: ${fmtHours(r.hours)} h`).join('\n')}`));
  }

  if (!isViewer(ctx, member)) return interaction.reply(ephemeral('Only HR and Leadership can do that.'));
  if (sub === 'preview') {
    const week = currentWeek(ctx);
    const ok = await interaction.user.send(promptMessage(week, logFor(ctx, interaction.user.id, week))).then(() => true, () => false);
    return interaction.reply(ephemeral(ok
      ? `Sent you the weekly DM for ${weekRange(week)}. Anything you log there is saved as your real entry.`
      : 'Your DMs are closed: allow direct messages from server members (Privacy Settings), then try again.'));
  }
  const { week, error } = weekFromOption(ctx, interaction.options.getString('week'));
  if (error) return interaction.reply(ephemeral(error));
  if (sub === 'status') return interaction.reply({ embeds: [summaryEmbed(ctx, week, summaryOf(ctx, week))], flags: MessageFlags.Ephemeral });
  if (sub === 'export') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return interaction.editReply({ content: `Hours and tasks for ${weekRange(week)}.`, files: [await csvFile(ctx, week)] });
  }
}

let task;
export default {
  name: 'hours',
  dm: true, // its buttons and form are used in DMs
  commands,

  async init(ctx) {
    const run = () => weeklyCheck(ctx).catch((e) => botLog(ctx, `⚠️ weekly hours: ${e.message}`));
    task = cron.schedule('*/10 * * * *', run, { timezone: ctx.config.timezone });
    await run();
  },

  command,

  async component(interaction, ctx, action, args) {
    if (action === 'open') return openForm(interaction, ctx, args[0]);
    if (action === 'submit') return submitForm(interaction, ctx, args[0]);
    if (action === 'remind') return remindMissing(interaction, ctx, args[0]);
  },

  stop() {
    task?.stop();
  },
};
