import cron from 'node-cron';
import { EmbedBuilder, escapeMarkdown, MessageFlags, SlashCommandBuilder } from 'discord.js';
import * as calendly from '../lib/calendly.js';
import { clock, freeAt, freeSlots, mondayOf, pickInterviewer, targetWeek, wallTime, weekRules } from '../lib/interviews.js';
import { botLog, COLORS, truncate, ts } from '../lib/log.js';
import { remindOnce } from '../lib/reminders.js';
import { redactSensitive } from '../lib/safety.js';
import { addDays, formatDate, todayIn } from '../lib/schedule.js';
import { matchApplicant, trackFor } from '../lib/wellfound.js';
import { fetchWhen2meet, SLOT_MINUTES } from '../lib/when2meet.js';

// Applicant interviews. Every Sunday at syncHour (Pacific) the bot reads the interviewers'
// when2meet, opens those hours on the Calendly first-round event for the coming week, and
// re-checks the interviews already booked. Every few minutes it picks up new bookings and gives
// each first-round one to the applicant's track lead (from Wellfound) if they're free, otherwise
// to whoever is free with the fewest interviews that week, pinging them in #interviews. Later
// rounds are only announced: their Calendly hours are set by hand, and each booking goes to the
// person in laterRounds. Settings: config/bot.config.js > interviews.

const cfgOf = (ctx) => ctx.config.interviews;
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const canManage = (ctx, member) => ctx.isStaff(member, cfgOf(ctx).managerRoles);
const enabled = () => Boolean(process.env.CALENDLY_TOKEN);

const commands = [
  new SlashCommandBuilder().setName('interviews').setDescription('Applicant interviews booked on Calendly (HR, Leadership)')
    .addSubcommand((s) => s.setName('week').setDescription('Interviews in the week open on Calendly, and who takes each'))
    .addSubcommand((s) => s.setName('sync').setDescription('Read the when2meet and update Calendly now (it also runs every Sunday evening)')),
].map((c) => c.toJSON());

// One job at a time: the Sunday run, the poll and /interviews sync all change the same rows.
let chain = Promise.resolve();
const queued = (fn) => {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
};

// A booking can outlive its interviewer's entry in `people`; it then shows the bare key.
const idsOf = (ctx, key) => ctx.layout.people.filter((p) => p.key === key).map((p) => p.discordId);
const mention = (ctx, key) => idsOf(ctx, key).map((id) => `<@${id}>`)[0] ?? key;
const nameOf = (ctx, key) => ctx.layout.people.find((p) => p.key === key)?.name ?? key;
const minutesOf = (row) => Math.round((new Date(row.end_time) - new Date(row.start_time)) / 60_000);
const rowsOf = (ctx) => ctx.db.prepare('SELECT * FROM interviews').all()
  .map((r) => ({ ...r, date: wallTime(r.start_time, ctx.config.timezone).date }));
// Later rounds aren't on the when2meet and don't count towards first-round load.
const firstRoundRows = (ctx) => rowsOf(ctx).filter((r) => !r.round);
const titleOf = (row) => (row.round ? `${row.round[0].toUpperCase()}${row.round.slice(1)}` : 'Interview');
const stale = (ctx, now = new Date()) => ctx.db.kv.get('interviews:week') !== targetWeek(now, ctx.config.timezone, cfgOf(ctx).syncHour);

// Looked up again on every Sunday run, so a duration changed in Calendly is picked up.
let interviewEvent = null;
async function calendlyEvent(ctx, fresh = false) {
  if (!interviewEvent || fresh) {
    const user = await calendly.me();
    const types = await calendly.eventTypes(user.uri);
    const type = calendly.namedEventType(types, cfgOf(ctx).eventName);
    if (!type) throw new Error(`No Calendly event type is named "${cfgOf(ctx).eventName}" (found: ${types.map((e) => e.name).join(', ') || 'none'}).`);
    interviewEvent = {
      user: user.uri, uri: type.uri, duration: type.duration, url: type.scheduling_url, active: type.active,
      rounds: await laterRounds(ctx, types),
    };
  }
  return interviewEvent;
}

// A later round whose event was renamed or removed is skipped with one warning, so it can't stop
// first-round bookings. It's looked for again on the next Sunday run or restart.
async function laterRounds(ctx, types) {
  const found = [];
  for (const round of cfgOf(ctx).laterRounds ?? []) {
    const type = calendly.namedEventType(types, round.eventName);
    if (type) found.push({ ...round, uri: type.uri });
    else if (ctx.db.once(`interviews:no-event:${round.eventName}`)) {
      await botLog(ctx, `⚠️ No Calendly event is named "${round.eventName}", so its bookings aren't being announced. Fix interviews.laterRounds.`);
    }
  }
  return found;
}

// The when2meet, or the copy from the last read if it can't be reached.
async function readGrid(ctx) {
  try {
    const grid = await fetchWhen2meet(cfgOf(ctx).when2meetUrl);
    ctx.db.kv.set('interviews:grid', grid);
    return grid;
  } catch (err) {
    const saved = ctx.db.kv.get('interviews:grid');
    if (!saved) throw err;
    await botLog(ctx, `⚠️ Couldn't read the interview when2meet (${err.message}), so the copy from the last read was used.`);
    return saved;
  }
}

const fixedOn = (ctx, date) => cfgOf(ctx).fixed?.find((f) => f.date === date) ?? null;

// The role the applicant applied for on Wellfound, if the invitee can be matched to them.
function roleOf(ctx, row) {
  const applicants = ctx.db.prepare('SELECT * FROM applicants').all();
  return matchApplicant(applicants, { name: row.applicant_name ?? '', email: row.applicant_email ?? '' })?.role ?? null;
}

// Who takes an interview, in order: the person fixed for that date; the applicant's track lead
// if they're free for all of it; whoever free has the fewest that week; anyone, if nobody is
// free (free: false).
function choose(ctx, grid, row, exclude = []) {
  const { interviewers, tracks = [] } = cfgOf(ctx);
  const wall = wallTime(row.start_time, ctx.config.timezone);
  const role = roleOf(ctx, row);
  const fixed = fixedOn(ctx, wall.date);
  if (fixed && !exclude.includes(fixed.person)) return { person: fixed.person, free: true, role };
  const free = freeAt(freeSlots(grid, interviewers), wall.weekday, wall.minute, minutesOf(row)).filter((p) => !exclude.includes(p));
  const lead = trackFor(role, tracks)?.person;
  if (lead && free.includes(lead)) return { person: lead, free: true, role };
  const candidates = free.length ? free : interviewers.map((i) => i.person).filter((p) => !exclude.includes(p));
  return { person: pickInterviewer(candidates, interviewers, firstRoundRows(ctx), mondayOf(wall.date)), free: free.length > 0, role };
}

function bookingEmbed(ctx, row, { event, invitee, free }) {
  const applicant = `${row.applicant_name ?? 'Applicant'}${row.applicant_email ? ` <${row.applicant_email}>` : ''}`;
  const embed = new EmbedBuilder()
    .setColor(COLORS.teal)
    .setTitle(truncate(`${titleOf(row)}: ${row.applicant_name ?? 'applicant'}`, 256))
    .addFields(
      { name: 'When', value: `${ts(row.start_time, 'F')} (${ts(row.start_time, 'R')}), ${minutesOf(row)} min`, inline: false },
      { name: 'Interviewer', value: mention(ctx, row.interviewer), inline: true },
      { name: 'Applicant', value: truncate(escapeMarkdown(applicant), 1024), inline: true },
    );
  if (row.role) embed.addFields({ name: 'Role', value: truncate(`${row.role} (Wellfound)`, 1024), inline: true });
  const where = event.location?.join_url ?? event.location?.location;
  if (where) embed.addFields({ name: 'Where', value: truncate(where, 1024), inline: false });
  for (const qa of (invitee?.questions_and_answers ?? []).slice(0, 3)) {
    embed.addFields({ name: truncate(qa.question || 'Question', 256), value: truncate(escapeMarkdown(redactSensitive(qa.answer || '—')), 1024), inline: false });
  }
  if (!free) embed.setDescription('⚠️ Nobody marked this time free on the when2meet, so it went to whoever has the fewest interviews. Swap if needed.');
  return embed;
}

// `round` is a later round's settings; without it this is a first-round booking.
async function assign(ctx, grid, event, round = null) {
  const uuid = calendly.uuidOf(event.uri);
  const invitee = await calendly.invitee(uuid);
  const row = {
    event_uuid: uuid, start_time: event.start_time, end_time: event.end_time,
    applicant_name: invitee?.name ?? null, applicant_email: invitee?.email ?? null, round: round?.label ?? null,
  };
  const { person, free, role } = round ? { person: round.person, free: true, role: roleOf(ctx, row) } : choose(ctx, grid, row);
  Object.assign(row, { interviewer: person, role });
  ctx.db.prepare('INSERT INTO interviews (event_uuid, start_time, end_time, applicant_name, applicant_email, interviewer, role, round) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uuid, row.start_time, row.end_time, row.applicant_name, row.applicant_email, person, role, row.round);
  try {
    const channel = await ctx.channel(cfgOf(ctx).channel);
    const msg = await channel.send({
      content: `${mention(ctx, person)} you have ${round ? `a ${round.label}` : 'an interview'}.`,
      embeds: [bookingEmbed(ctx, row, { event, invitee, free })],
      allowedMentions: { users: idsOf(ctx, person) },
    });
    ctx.db.prepare('UPDATE interviews SET message_id = ? WHERE event_uuid = ?').run(msg.id, uuid);
  } catch (err) {
    // Not posted means nobody knows, so forget it and let the next poll try again.
    ctx.db.prepare('DELETE FROM interviews WHERE event_uuid = ?').run(uuid);
    throw err;
  }
}

// Replies under a booking's post, pinging `ping`, after changing its embed with `edit`.
async function follow(ctx, row, { content, ping, edit }) {
  const channel = await ctx.channel(cfgOf(ctx).channel);
  const original = row.message_id ? await channel.messages.fetch(row.message_id).catch(() => null) : null;
  if (edit && original?.embeds[0]) await original.edit({ embeds: [edit(EmbedBuilder.from(original.embeds[0]))] }).catch(() => {});
  await channel.send({
    content: `${mention(ctx, ping)} ${content}`,
    ...(original ? { reply: { messageReference: original.id } } : {}),
    allowedMentions: { users: idsOf(ctx, ping), repliedUser: false },
  });
}

async function cancel(ctx, row, event) {
  ctx.db.prepare("UPDATE interviews SET status = 'canceled' WHERE event_uuid = ?").run(row.event_uuid);
  const reason = event.cancellation?.reason;
  await follow(ctx, row, {
    content: `❌ Cancelled ${event.cancellation?.canceler_type === 'host' ? 'on Calendly' : 'by the applicant'}${reason ? `: "${truncate(escapeMarkdown(redactSensitive(reason)), 300)}"` : '.'}`,
    ping: row.interviewer,
    edit: (embed) => embed.setColor(COLORS.slate).setTitle(truncate(`Cancelled: ${row.applicant_name ?? 'applicant'}`, 256)),
  });
}

// Runs every minute: a reply under the booking, pinging whoever takes it now, pingMinutesBefore
// it starts. Skipped when the booking or a handover pinged them inside that window already.
// Reads only the database, so Calendly being down doesn't hold it up.
export async function remindSoon(ctx, now = new Date()) {
  const lead = cfgOf(ctx).pingMinutesBefore * 60_000;
  const rows = ctx.db.prepare("SELECT * FROM interviews WHERE status = 'active'").all();
  for (const row of rows) {
    const start = new Date(row.start_time);
    if (now < start - lead || now >= start) continue;
    if (new Date(`${row.assigned_at.replace(' ', 'T')}Z`) >= start - lead) continue;
    await remindOnce(ctx, `interview-soon:${row.event_uuid}`, () => follow(ctx, row, {
      content: `⏰ Your ${row.round ?? 'interview'} with **${escapeMarkdown(row.applicant_name ?? 'the applicant')}** starts ${ts(start, 'R')} (${ts(start, 't')}).`,
      ping: row.interviewer,
    }));
  }
}

// New bookings get an interviewer; bookings that left Calendly's active list are checked for a
// cancellation (a reschedule is a cancellation plus a new booking).
export async function poll(ctx, now = new Date()) {
  const { user, uri, rounds } = await calendlyEvent(ctx);
  const events = await calendly.activeEvents(user, [uri, ...rounds.map((r) => r.uri)], now.toISOString());
  const known = new Map(ctx.db.prepare('SELECT * FROM interviews').all().map((r) => [r.event_uuid, r]));
  const booked = events.filter((e) => !known.has(calendly.uuidOf(e.uri)));
  const roundOf = (e) => rounds.find((r) => r.uri === e.event_type);
  // Later rounds first: they don't need the when2meet, which can be down.
  for (const e of booked.filter(roundOf)) await assign(ctx, null, e, roundOf(e));
  const firstRound = booked.filter((e) => !roundOf(e));
  if (firstRound.length) {
    const grid = await readGrid(ctx);
    for (const e of firstRound) await assign(ctx, grid, e);
  }
  const active = new Set(events.map((e) => calendly.uuidOf(e.uri)));
  for (const r of known.values()) {
    if (r.status !== 'active' || new Date(r.start_time) <= now || active.has(r.event_uuid)) continue;
    const e = await calendly.event(r.event_uuid);
    if (e.status === 'canceled') await cancel(ctx, r, e);
  }
}

async function postWeek(ctx, { week, rules, free, url }) {
  const cfg = cfgOf(ctx);
  const weekEnd = addDays(week, 7);
  const rows = firstRoundRows(ctx).filter((r) => r.status === 'active' && r.date >= week && r.date < weekEnd);
  const days = rules.map((r) => `**${formatDate(r.date)}**: ${r.intervals.map((i) => `${clock(i.from)}–${clock(i.to)}`).join(', ') || 'closed'}`);
  const people = cfg.interviewers.map((i) => {
    const hours = (free.get(i.person).size * SLOT_MINUTES) / 60;
    const booked = rows.filter((r) => r.interviewer === i.person).length;
    return `${nameOf(ctx, i.person)}: ${hours} h free, ${booked} booked`;
  });
  const embed = new EmbedBuilder()
    .setColor(COLORS.teal)
    .setTitle(`🗓️ Interview hours for ${formatDate(week)} – ${formatDate(addDays(week, 6))}`)
    .setDescription(truncate(`Open on Calendly from the [when2meet](${cfg.when2meetUrl}), Pacific time:\n${days.join('\n')}`, 4096))
    .addFields({ name: 'Interviewers', value: truncate(people.join('\n'), 1024), inline: false });
  if (url) embed.addFields({ name: 'Booking link for applicants', value: url, inline: false });
  const channel = await ctx.channel(cfg.channel);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
}

// The Sunday run: Calendly hours for the coming week, then the bookings already in it.
export async function sync(ctx, now = new Date()) {
  const cfg = cfgOf(ctx);
  const tz = ctx.config.timezone;
  const event = await calendlyEvent(ctx, true);
  if (!event.active) await botLog(ctx, `⚠️ "${cfg.eventName}" is turned off in Calendly, so applicants can't book it. Turn it on under Event types.`);
  const grid = await readGrid(ctx);
  for (const name of grid.people) {
    const listed = cfg.interviewers.some((i) => i.when2meet.toLowerCase() === name.toLowerCase());
    if (!listed && ctx.db.once(`interviews:unlisted:${name}`)) {
      await botLog(ctx, `ℹ️ "${name}" is on the interview when2meet but not in interviews.interviewers, so they get no interviews.`);
    }
  }

  const week = targetWeek(now, tz, cfg.syncHour);
  const free = freeSlots(grid, cfg.interviewers);
  const { dates, rules } = weekRules(free, week, event.duration, todayIn(tz, now));
  await calendly.setAvailability(event.uri, tz, rules);
  ctx.db.kv.set('interviews:week', week);

  const changed = [];
  const weekEnd = addDays(week, 7);
  for (const r of firstRoundRows(ctx)) {
    if (r.status !== 'active' || new Date(r.start_time) <= now || r.date >= weekEnd || fixedOn(ctx, r.date)) continue;
    const wall = wallTime(r.start_time, tz);
    if (freeAt(free, wall.weekday, wall.minute, minutesOf(r)).includes(r.interviewer)) continue;
    const next = choose(ctx, grid, r, [r.interviewer]);
    if (next.free) {
      ctx.db.prepare("UPDATE interviews SET interviewer = ?, assigned_at = datetime('now') WHERE event_uuid = ?").run(next.person, r.event_uuid);
      await follow(ctx, r, {
        content: `🔁 This one is yours now: the when2meet no longer has ${mention(ctx, r.interviewer)} free then.`,
        ping: next.person,
        edit: (embed) => embed.setFields(embed.data.fields.map((f) => (f.name === 'Interviewer' ? { ...f, value: mention(ctx, next.person) } : f))),
      });
    } else {
      await follow(ctx, r, {
        content: '⚠️ The when2meet no longer has you free for this one, and nobody else is free then either. Swap with someone or reschedule with the applicant.',
        ping: r.interviewer,
      });
    }
    changed.push(r);
  }

  await postWeek(ctx, { week, rules: dates, free, url: event.url });
  return { week, changed };
}

function showWeek(interaction, ctx) {
  const cfg = cfgOf(ctx);
  const week = targetWeek(new Date(), ctx.config.timezone, cfg.syncHour);
  const weekEnd = addDays(week, 7);
  const rows = rowsOf(ctx).filter((r) => r.date >= week && r.date < weekEnd).sort((a, b) => a.start_time.localeCompare(b.start_time));
  const counts = cfg.interviewers.map((i) => `${nameOf(ctx, i.person).split(' ')[0]} ${rows.filter((r) => r.status === 'active' && r.interviewer === i.person).length}`);
  const lines = rows.map((r) => `• ${ts(r.start_time, 'f')} · ${escapeMarkdown(r.applicant_name ?? 'Applicant')} · ${mention(ctx, r.interviewer)}${r.round ? ` · ${r.round}` : ''}${r.status === 'canceled' ? ' · ❌ cancelled' : ''}`);
  const head = `🗓️ **Interviews ${formatDate(week)} – ${formatDate(addDays(week, 6))}** (${counts.join(' · ')})`;
  return interaction.reply(ephemeral(truncate(`${head}\n${lines.join('\n') || 'None booked yet.'}`, 1990)));
}

// Each distinct failure is logged once, not on every retry.
const lastError = {};
const logged = (ctx, what, run) => run.then(() => { lastError[what] = ''; }, (err) => {
  if (err.message !== lastError[what]) botLog(ctx, `⚠️ ${what}: ${err.message}`);
  lastError[what] = err.message;
});

let task;
let pollTimer;
let reminderTimer;
export default {
  name: 'interviews',
  commands,

  async init(ctx) {
    if (!enabled()) {
      await botLog(ctx, 'ℹ️ Interview scheduling is off: set CALENDLY_TOKEN to turn it on.');
      return;
    }
    const cfg = cfgOf(ctx);
    // The Sunday run, and on every poll a catch-up if it was missed (first start, the bot down
    // on Sunday evening, or Calendly failing then). Not awaited, so Calendly and when2meet don't
    // hold up the other modules.
    const runSync = () => logged(ctx, 'interview sync', queued(() => (stale(ctx) ? sync(ctx) : null)));
    const tick = () => {
      runSync();
      logged(ctx, 'interview bookings', queued(() => poll(ctx)));
    };
    task = cron.schedule(`0 ${cfg.syncHour} * * 0`, runSync, { timezone: ctx.config.timezone });
    pollTimer = setInterval(tick, cfg.pollMinutes * 60_000);
    tick();
    // Not queued: a slow Calendly sync mustn't make a reminder late.
    const remind = () => logged(ctx, 'interview reminders', remindSoon(ctx));
    reminderTimer = setInterval(remind, 60_000);
    remind();
  },

  async command(interaction, ctx) {
    if (!canManage(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR and Leadership can use /interviews.'));
    if (!enabled()) return interaction.reply(ephemeral('Interview scheduling is off: CALENDLY_TOKEN isn\'t set on the bot.'));
    if (interaction.options.getSubcommand() === 'week') return showWeek(interaction, ctx);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { week, changed } = await queued(() => sync(ctx));
    const moved = changed.length ? ` ${changed.length} booked interview${changed.length === 1 ? '' : 's'} needed a new interviewer; see the replies there.` : '';
    return interaction.editReply(`Calendly now offers the when2meet hours for the week of ${formatDate(week)}. The summary is in <#${ctx.ids.channel(cfgOf(ctx).channel)}>.${moved}`);
  },

  stop() {
    task?.stop();
    clearInterval(pollTimer);
    clearInterval(reminderTimer);
  },
};
