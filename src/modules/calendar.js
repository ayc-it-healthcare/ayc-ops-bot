import cron from 'node-cron';
import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { dueReminders, meetingsStartingSoon, upcoming } from '../lib/calendar.js';
import { botLog, ts } from '../lib/log.js';
import { postTo, remindOnce } from '../lib/reminders.js';
import { clock, formatDate, hourIn, todayIn } from '../lib/schedule.js';

// The company calendar from the operating plan: recurring meetings and filing deadlines, posted
// in the owning team's channel at config.calendar.reminderHour (Pacific). Meetings with a time
// also ping their team pingMinutesBefore they start. Items live in config/bot.config.js > calendar.

const commands = [
  new SlashCommandBuilder().setName('calendar').setDescription('Company deadlines and recurring meetings coming up')
    .addIntegerOption((o) => o.setName('days').setDescription('How many days ahead (default 45)').setMinValue(1).setMaxValue(366)),
].map((c) => c.toJSON());

export function reminderText({ item, date, daysLeft }) {
  const head = daysLeft === 0
    ? `📅 Today: **${item.name}**`
    : `⏰ **${item.name}** is due **${formatDate(date)}** (in ${daysLeft} day${daysLeft === 1 ? '' : 's'}).`;
  return item.note ? `${head}\n${item.note}` : head;
}

// Discord timestamps, so everyone reads the time in their own timezone.
export function meetingText({ item, start, end }) {
  const head = `⏰ **${item.name}** starts ${ts(start, 'R')}, at ${ts(start, 't')}${end ? `–${ts(end, 't')}` : ''}.`;
  return item.note ? `${head}\n${item.note}` : head;
}

// One item failing (say, a channel that was deleted) doesn't stop the rest.
export async function dailyCheck(ctx, today = todayIn(ctx.config.timezone)) {
  for (const r of dueReminders(ctx.config.calendar.items, today)) {
    await remindOnce(ctx, `cal:${r.item.key}:${r.date}:${r.daysLeft}`, () => postTo(ctx, r.item.channel, r.item.role, ctx.render(reminderText(r))))
      .catch((e) => botLog(ctx, `⚠️ calendar ${r.item.key}: ${e.message}`));
  }
}

// Runs every minute: pings each meeting's team once, pingMinutesBefore it starts.
export async function meetingCheck(ctx, now = new Date()) {
  const { items, pingMinutesBefore } = ctx.config.calendar;
  for (const m of meetingsStartingSoon(items, now, ctx.config.timezone, pingMinutesBefore)) {
    await remindOnce(ctx, `meet:${m.item.key}:${m.date}`, () => postTo(ctx, m.item.channel, m.item.role, ctx.render(meetingText(m))))
      .catch((e) => botLog(ctx, `⚠️ meeting ping ${m.item.key}: ${e.message}`));
  }
}

// Only list items posted in channels the person can see.
function canSee(ctx, member, channelKey) {
  const channel = ctx.guild.channels.cache.get(ctx.ids.channel(channelKey) ?? '');
  return Boolean(channel?.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel));
}

function showUpcoming(interaction, ctx) {
  const days = interaction.options.getInteger('days') ?? 45;
  const today = todayIn(ctx.config.timezone);
  const rows = upcoming(ctx.config.calendar.items, today, days).filter((r) => canSee(ctx, interaction.member, r.item.channel));
  if (!rows.length) {
    return interaction.reply({ content: `Nothing on the calendar for you in the next ${days} days.`, flags: MessageFlags.Ephemeral });
  }
  const lines = [];
  for (const r of rows) {
    const line = `• **${formatDate(r.date)}**${r.item.time ? ` ${clock(r.item.time)}` : ''} · ${r.item.name} · <#${ctx.ids.channel(r.item.channel)}>`;
    if ([...lines, line].join('\n').length > 1800) {
      lines.push(`…and ${rows.length - lines.length} more. Try a shorter \`days\`.`);
      break;
    }
    lines.push(line);
  }
  return interaction.reply({
    content: `🗓️ **Next ${days} days**\n${lines.join('\n')}`,
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
  });
}

let task;
let pingTimer;
export default {
  name: 'calendar',
  commands,

  async init(ctx) {
    const { reminderHour } = ctx.config.calendar;
    const run = () => dailyCheck(ctx).catch((e) => botLog(ctx, `⚠️ calendar daily check: ${e.message}`));
    task = cron.schedule(`0 ${reminderHour} * * *`, run, { timezone: ctx.config.timezone });
    const ping = () => meetingCheck(ctx).catch((e) => botLog(ctx, `⚠️ meeting pings: ${e.message}`));
    pingTimer = setInterval(ping, 60_000);
    await ping();
    // Catch up if the bot (re)started after today's reminder time.
    if (hourIn(ctx.config.timezone) >= reminderHour) await run();
  },

  async command(interaction, ctx) {
    return showUpcoming(interaction, ctx);
  },

  stop() {
    task?.stop();
    clearInterval(pingTimer);
  },
};
