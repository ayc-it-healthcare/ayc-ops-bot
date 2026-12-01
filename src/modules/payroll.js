import cron from 'node-cron';
import {
  AttachmentBuilder, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder,
  TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { botLog, COLORS, pinQuietly } from '../lib/log.js';
import { postTo, remindOnce } from '../lib/reminders.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import {
  addDays, daysBetween, formatDate, formatRange, hourIn, nextPayroll, periodFor, periodPaidOn, todayIn,
  upcomingDeadlines, upcomingPeriods,
} from '../lib/schedule.js';

const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, ...extra });
const periodOption = (o) => o.setName('period_start').setDescription('First day of the pay period, YYYY-MM-DD (default: next payroll)').setMinLength(10).setMaxLength(10);

const commands = [
  new SlashCommandBuilder().setName('timesheet').setDescription('Your hours for a pay period')
    .addSubcommand((s) => s.setName('submit').setDescription('Submit or update your hours'))
    .addSubcommand((s) => s.setName('view').setDescription('See your recent submissions')),
  new SlashCommandBuilder().setName('payroll').setDescription('Pay schedule and Finance tools')
    .addSubcommand((s) => s.setName('schedule').setDescription('Upcoming paydays and payroll tax deadlines'))
    .addSubcommand((s) => s.setName('status').setDescription('Finance: who has submitted timesheets').addStringOption(periodOption))
    .addSubcommand((s) => s.setName('export').setDescription('Finance: download timesheets as CSV').addStringOption(periodOption)),
].map((c) => c.toJSON());

const cfgOf = (ctx) => ctx.config.payroll;
const today = (ctx) => todayIn(ctx.config.timezone);
const fmtHours = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// Validate a 'YYYY-MM-DD' that should be the first day of a pay period.
function parsePeriod(ctx, value) {
  const cfg = cfgOf(ctx);
  if (!value) return { period: nextPayroll(today(ctx), cfg) };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    return { error: 'Use the format YYYY-MM-DD.' };
  }
  const period = periodFor(value, cfg);
  if (period.start !== value) return { error: `That date is inside the period that starts ${period.start}. Use the period's first day.` };
  return { period };
}

async function expectedMembers(ctx) {
  const members = await ctx.guild.members.fetch();
  return members.filter((m) => !m.user.bot && ctx.hasRole(m, ...cfgOf(ctx).timesheetRoles));
}
const timesheetsFor = (ctx, start) => ctx.db.prepare('SELECT * FROM timesheets WHERE period_start = ? ORDER BY display_name').all(start);

// ---- /timesheet

function timesheetModal(ctx) {
  const period = nextPayroll(today(ctx), cfgOf(ctx));
  const input = (id, { value, required = true, max = 6, style = TextInputStyle.Short } = {}) => {
    const t = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max);
    if (value !== undefined) t.setValue(value);
    return t;
  };
  return new ModalBuilder().setCustomId('payroll:timesheet').setTitle('Timesheet').addLabelComponents(
    new LabelBuilder().setLabel('Pay period start').setDescription(`First day of the period (${formatRange(period)} is ${period.start})`)
      .setTextInputComponent(input('period', { value: period.start, max: 10 })),
    new LabelBuilder().setLabel('Regular hours').setTextInputComponent(input('regular')),
    new LabelBuilder().setLabel('Overtime hours').setTextInputComponent(input('overtime', { value: '0' })),
    new LabelBuilder().setLabel('PTO / sick hours').setTextInputComponent(input('pto', { value: '0' })),
    new LabelBuilder().setLabel('Notes').setDescription('Optional: missed punches, shift swaps, anything Finance should know')
      .setTextInputComponent(input('notes', { required: false, max: 500, style: TextInputStyle.Paragraph })),
  );
}

async function submitTimesheet(interaction, ctx) {
  const f = interaction.fields;
  const { period, error } = parsePeriod(ctx, f.getTextInputValue('period').trim());
  if (error) return interaction.reply(ephemeral(`Pay period start: ${error}`));
  if (period.start > periodFor(today(ctx), cfgOf(ctx)).start) return interaction.reply(ephemeral("That period hasn't started yet."));

  const hours = {};
  for (const key of ['regular', 'overtime', 'pto']) {
    const raw = f.getTextInputValue(key).trim() || '0';
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || Number(raw) > 400) {
      return interaction.reply(ephemeral(`"${raw}" isn't a valid number of ${key} hours.`));
    }
    hours[key] = Number(raw);
  }
  const notes = f.getTextInputValue('notes').trim();
  if (containsSensitive(notes)) return interaction.reply(ephemeral(SENSITIVE_WARNING));

  const existed = ctx.db.prepare('SELECT 1 FROM timesheets WHERE user_id = ? AND period_start = ?').get(interaction.user.id, period.start);
  ctx.db.prepare(`
    INSERT INTO timesheets (user_id, display_name, period_start, period_end, regular_hours, overtime_hours, pto_hours, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, period_start) DO UPDATE SET
      display_name = excluded.display_name, regular_hours = excluded.regular_hours,
      overtime_hours = excluded.overtime_hours, pto_hours = excluded.pto_hours,
      notes = excluded.notes, submitted_at = datetime('now')`)
    .run(interaction.user.id, interaction.member.displayName, period.start, period.end, hours.regular, hours.overtime, hours.pto, notes || null);

  const log = await ctx.channel('timesheets');
  await log.send({
    embeds: [new EmbedBuilder()
      .setTitle(`🕒 Timesheet ${existed ? 'updated' : 'submitted'} · ${interaction.member.displayName}`)
      .setColor(existed ? COLORS.amber : COLORS.teal)
      .addFields(
        { name: 'Period', value: formatRange(period), inline: true },
        { name: 'Regular', value: fmtHours(hours.regular), inline: true },
        { name: 'Overtime', value: fmtHours(hours.overtime), inline: true },
        { name: 'PTO / sick', value: fmtHours(hours.pto), inline: true },
        ...(notes ? [{ name: 'Notes', value: notes.slice(0, 1024) }] : []),
      )
      .setFooter({ text: interaction.user.id })
      .setTimestamp()],
    allowedMentions: { parse: [] },
  });
  return interaction.reply(ephemeral(
    `${existed ? 'Updated' : 'Got it'}: ${fmtHours(hours.regular)} regular, ${fmtHours(hours.overtime)} overtime, ${fmtHours(hours.pto)} PTO for ${formatRange(period)} (payday ${formatDate(period.payday)}).`,
  ));
}

function viewTimesheets(interaction, ctx) {
  const rows = ctx.db.prepare('SELECT * FROM timesheets WHERE user_id = ? ORDER BY period_start DESC LIMIT 4').all(interaction.user.id);
  if (!rows.length) return interaction.reply(ephemeral('No timesheets yet. Use `/timesheet submit`.'));
  const lines = rows.map((r) => `• **${formatRange({ start: r.period_start, end: r.period_end })}**: ${fmtHours(r.regular_hours)} reg · ${fmtHours(r.overtime_hours)} OT · ${fmtHours(r.pto_hours)} PTO`);
  return interaction.reply(ephemeral(`Your recent timesheets:\n${lines.join('\n')}`));
}

// ---- /payroll

const isFinance = (ctx, member) => ctx.isStaff(member, cfgOf(ctx).financeRoles);

function scheduleText(ctx) {
  const cfg = cfgOf(ctx);
  const periods = upcomingPeriods(today(ctx), cfg, 3);
  return [
    `📅 **Pay schedule** · ${cfg.frequency} · Pacific time`,
    '**Next paydays**',
    ...periods.map((p) => `• **${formatDate(p.payday)}** for ${formatRange(p)}`),
    'Timesheets are due on the last day of each period. Submit with `/timesheet submit`.',
  ].join('\n');
}

function showSchedule(interaction, ctx) {
  const deadlines = upcomingDeadlines(today(ctx), ctx.config.taxes, 60);
  const warning = cfgOf(ctx).confirmed ? '' : '⚠️ **Placeholder schedule.** Finance hasn\'t confirmed it yet.\n\n';
  const taxes = isFinance(ctx, interaction.member) && deadlines.length
    ? `\n\n🧾 **Tax deadlines, next 60 days**\n${deadlines.map((d) => `• ${formatDate(d.date)}: ${d.name}`).join('\n')}`
    : '';
  return interaction.reply(ephemeral(`${warning}${scheduleText(ctx)}${taxes}`));
}

async function status(interaction, ctx) {
  if (!isFinance(ctx, interaction.member)) return interaction.reply(ephemeral('Only Finance and Leadership can see timesheet status.'));
  const { period, error } = parsePeriod(ctx, interaction.options.getString('period_start'));
  if (error) return interaction.reply(ephemeral(error));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const rows = timesheetsFor(ctx, period.start);
  const done = new Set(rows.map((r) => r.user_id));
  const missing = (await expectedMembers(ctx)).filter((m) => !done.has(m.id));
  const embed = new EmbedBuilder()
    .setTitle(`Timesheets · ${formatRange(period)}`).setColor(missing.size ? COLORS.amber : COLORS.green)
    .setDescription(`Payday ${formatDate(period.payday)}`)
    .addFields(
      { name: `Submitted (${rows.length})`, value: (rows.map((r) => `${r.display_name}: ${fmtHours(r.regular_hours)} + ${fmtHours(r.overtime_hours)} OT + ${fmtHours(r.pto_hours)} PTO`).join('\n') || '—').slice(0, 1024) },
      { name: `Missing (${missing.size})`, value: (missing.map((m) => `<@${m.id}>`).join(' ') || 'Nobody 🎉').slice(0, 1024) },
    );
  return interaction.editReply({ embeds: [embed] });
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function exportCsv(interaction, ctx) {
  if (!isFinance(ctx, interaction.member)) return interaction.reply(ephemeral('Only Finance and Leadership can export timesheets.'));
  const { period, error } = parsePeriod(ctx, interaction.options.getString('period_start'));
  if (error) return interaction.reply(ephemeral(error));
  const rows = timesheetsFor(ctx, period.start);
  const header = ['name', 'discord_id', 'period_start', 'period_end', 'regular_hours', 'overtime_hours', 'pto_hours', 'notes', 'submitted_at_utc'];
  const lines = rows.map((r) => [r.display_name, r.user_id, r.period_start, r.period_end, r.regular_hours, r.overtime_hours, r.pto_hours, r.notes, r.submitted_at].map(csvCell).join(','));
  const file = new AttachmentBuilder(Buffer.from([header.join(','), ...lines].join('\n')), { name: `timesheets-${period.start}.csv` });
  return interaction.reply(ephemeral(`${rows.length} timesheet${rows.length === 1 ? '' : 's'} for ${formatRange(period)}.`, { files: [file] }));
}

// ---- Daily reminders

async function ensureScheduleMessage(ctx) {
  const channel = await ctx.channel('payroll-announcements');
  const text = scheduleText(ctx);
  const saved = ctx.db.kv.get('payroll:scheduleMessage');
  const msg = saved?.channelId === channel.id ? await channel.messages.fetch(saved.messageId).catch(() => null) : null;
  if (msg) {
    if (msg.content !== text) await msg.edit(text);
    return;
  }
  const sent = await channel.send({ content: text, allowedMentions: { parse: [] } });
  await pinQuietly(sent, 'Pay schedule').catch(() => {});
  ctx.db.kv.set('payroll:scheduleMessage', { channelId: channel.id, messageId: sent.id });
}

export async function dailyCheck(ctx) {
  const cfg = cfgOf(ctx);
  const now = today(ctx);

  if (cfg.confirmed) {
    const p = periodFor(now, cfg);
    if (daysBetween(now, p.end) === cfg.timesheetReminderDaysBefore) {
      await remindOnce(ctx, `timesheet-soon:${p.start}`, () => postTo(ctx, 'payroll-announcements', 'employee',
        `⏰ Timesheets for **${formatRange(p)}** are due **${formatDate(p.end)}**. Submit with \`/timesheet submit\`.`));
    }
    if (now === p.end) {
      await remindOnce(ctx, `timesheet-today:${p.start}`, () => postTo(ctx, 'payroll-announcements', 'employee',
        `⏰ Timesheets for **${formatRange(p)}** are due **today**. Submit with \`/timesheet submit\`.`));
    }

    const run = periodPaidOn(addDays(now, cfg.runPayrollDaysBefore), cfg);
    if (run) {
      await remindOnce(ctx, `run-payroll:${run.start}`, async () => {
        const rows = timesheetsFor(ctx, run.start);
        const done = new Set(rows.map((r) => r.user_id));
        const missing = (await expectedMembers(ctx)).filter((m) => !done.has(m.id));
        const embed = new EmbedBuilder()
          .setTitle(`Run payroll: ${formatRange(run)}`).setColor(COLORS.amber)
          .setDescription([
            `Payday is **${formatDate(run.payday)}**.`,
            `☐ Timesheets: ${rows.length} submitted, ${missing.size} missing${missing.size ? ` (${missing.map((m) => `<@${m.id}>`).join(' ')})` : ''}`.slice(0, 1500),
            `☐ \`/payroll export period_start:${run.start}\``,
            '☐ Review overtime and PTO',
            '☐ Run payroll in time for direct deposit on payday',
            '☐ Make payroll tax deposits on schedule',
          ].join('\n'));
        await postTo(ctx, 'payroll-processing', 'finance', 'payroll is coming up.', [embed]);
      });
    }

    const paid = periodPaidOn(now, cfg);
    if (paid) {
      await remindOnce(ctx, `payday:${paid.start}`, () => postTo(ctx, 'payroll-announcements', null,
        `💸 Today is payday for **${formatRange(paid)}**. Questions go to Finance in <#${ctx.ids.channel('finance-help')}>.`));
    }
    await ensureScheduleMessage(ctx);
  }

  const { remindDaysBefore } = ctx.config.taxes;
  for (const d of upcomingDeadlines(now, ctx.config.taxes, Math.max(...remindDaysBefore))) {
    const left = daysBetween(now, d.date);
    if (!remindDaysBefore.includes(left)) continue;
    await remindOnce(ctx, `tax:${d.name}:${d.date}:${left}`, () => postTo(ctx, 'taxes', 'finance',
      `🧾 **${d.name}** is due **${formatDate(d.date)}** (in ${left} days). Confirm the amount and filing with your accountant.`));
  }
}

let task;
export default {
  name: 'payroll',
  commands,

  async init(ctx) {
    const cfg = cfgOf(ctx);
    if (!cfg.confirmed) {
      await botLog(ctx, 'ℹ️ Payroll schedule is still a placeholder. Employee reminders are off until `payroll.confirmed = true` in config/bot.config.js. Tax reminders still run.');
    }
    const run = () => dailyCheck(ctx).catch((e) => botLog(ctx, `⚠️ payroll daily check: ${e.message}`));
    task = cron.schedule(`0 ${cfg.reminderHour} * * *`, run, { timezone: ctx.config.timezone });
    // Catch up if the bot (re)started after today's reminder time.
    if (hourIn(ctx.config.timezone) >= cfg.reminderHour) await run();
  },

  async command(interaction, ctx) {
    const sub = interaction.options.getSubcommand();
    if (interaction.commandName === 'timesheet') {
      if (sub === 'view') return viewTimesheets(interaction, ctx);
      if (!ctx.isStaff(interaction.member, [...cfgOf(ctx).timesheetRoles, ...cfgOf(ctx).financeRoles])) {
        return interaction.reply(ephemeral('Timesheets are for employees. Finish onboarding first.'));
      }
      return interaction.showModal(timesheetModal(ctx));
    }
    if (sub === 'schedule') return showSchedule(interaction, ctx);
    if (sub === 'status') return status(interaction, ctx);
    if (sub === 'export') return exportCsv(interaction, ctx);
  },

  async component(interaction, ctx, action) {
    if (action === 'timesheet') return submitTimesheet(interaction, ctx);
  },

  stop() {
    task?.stop();
  },
};
