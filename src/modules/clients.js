import cron from 'node-cron';
import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { addMonths, maintenanceInvoices, paymentReminders, seedClients, STATUSES, usd } from '../lib/clients.js';
import { audit, botLog, COLORS } from '../lib/log.js';
import { postTo, remindOnce } from '../lib/reminders.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { formatDate, hourIn, todayIn } from '../lib/schedule.js';

// Client tracker: contract value, installments, maintenance terms, and reminders to Finance.
// Pharmacy business details only. Patient information never goes here.

const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });
const cfgOf = (ctx) => ctx.config.clients;
const canManage = (ctx, member) => ctx.isStaff(member, cfgOf(ctx).managerRoles);

const clientOption = (o) => o.setName('client').setDescription('Client name').setRequired(true).setAutocomplete(true).setMaxLength(100);
const dateOption = (name, description) => (o) => o.setName(name).setDescription(description).setRequired(true).setMinLength(10).setMaxLength(10);
const statusChoices = STATUSES.map((s) => ({ name: s, value: s }));

const commands = [
  new SlashCommandBuilder().setName('client').setDescription('Clients, payments and maintenance (Finance, Leadership, Sales)')
    .addSubcommand((s) => s.setName('list').setDescription('All clients with status and payments'))
    .addSubcommand((s) => s.setName('view').setDescription('One client: terms, installments, maintenance').addStringOption(clientOption))
    .addSubcommand((s) => s.setName('add').setDescription('Add a client')
      .addStringOption((o) => o.setName('name').setDescription('Business name').setRequired(true).setMaxLength(100))
      .addStringOption((o) => o.setName('services').setDescription('What we are building, e.g. Website + mobile app').setRequired(true).setMaxLength(100))
      .addNumberOption((o) => o.setName('price').setDescription('Contract total in USD').setRequired(true).setMinValue(0))
      .addStringOption((o) => o.setName('address').setDescription('Business address').setMaxLength(200))
      .addStringOption((o) => o.setName('secured_by').setDescription('Who closed it').setMaxLength(80))
      .addStringOption((o) => o.setName('status').setDescription('Default: confirmed').addChoices(...statusChoices)))
    .addSubcommand((s) => s.setName('status').setDescription('Change a client\'s status').addStringOption(clientOption)
      .addStringOption((o) => o.setName('status').setDescription('New status').setRequired(true).addChoices(...statusChoices)))
    .addSubcommand((s) => s.setName('installment').setDescription('Schedule a payment the client owes').addStringOption(clientOption)
      .addStringOption(dateOption('due_date', 'Due date, YYYY-MM-DD'))
      .addNumberOption((o) => o.setName('amount').setDescription('Amount in USD').setRequired(true).setMinValue(0.01))
      .addStringOption((o) => o.setName('label').setDescription('e.g. Installment 1 of 4').setMaxLength(60)))
    .addSubcommand((s) => s.setName('paid').setDescription('Mark a scheduled payment as received')
      .addIntegerOption((o) => o.setName('payment').setDescription('Payment number from /client view (P-#)').setRequired(true).setMinValue(1))
      .addStringOption((o) => o.setName('date').setDescription('Date received, YYYY-MM-DD (default: today)').setMinLength(10).setMaxLength(10)))
    .addSubcommand((s) => s.setName('maintenance').setDescription('Set monthly maintenance terms').addStringOption(clientOption)
      .addNumberOption((o) => o.setName('monthly').setDescription('Monthly fee in USD').setRequired(true).setMinValue(0))
      .addStringOption(dateOption('start', 'First maintenance month, YYYY-MM-DD'))
      .addIntegerOption((o) => o.setName('min_months').setDescription('Lock-in, in months (e.g. 6)').setMinValue(0).setMaxValue(120))
      .addIntegerOption((o) => o.setName('free_months').setDescription('Months at the start with no invoice (e.g. 1)').setMinValue(0).setMaxValue(24)))
    .addSubcommand((s) => s.setName('note').setDescription('Replace a client\'s notes').addStringOption(clientOption)
      .addStringOption((o) => o.setName('text').setDescription('Notes (business details only, no patient information)').setRequired(true).setMaxLength(500))),
].map((c) => c.toJSON());

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const findClient = (ctx, name) => ctx.db.prepare('SELECT * FROM clients WHERE name = ? COLLATE NOCASE').get(name.trim());
const paymentsOf = (ctx, id) => ctx.db.prepare('SELECT * FROM client_payments WHERE client_id = ? ORDER BY due_date, id').all(id);
const payNo = (id) => `P-${id}`;
const monthName = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function summary(ctx, client) {
  const payments = paymentsOf(ctx, client.id);
  const paid = payments.filter((p) => p.paid_at).reduce((s, p) => s + p.amount_usd, 0);
  const next = payments.find((p) => !p.paid_at);
  return { payments, paid, next };
}

function maintenanceText(c) {
  if (!c.maintenance_start || c.maintenance_usd == null) return 'Not set. Use `/client maintenance`.';
  const parts = [`${usd(c.maintenance_usd)}/month from ${formatDate(c.maintenance_start)}`];
  if (c.maintenance_free_months) {
    parts.push(`first ${c.maintenance_free_months} month${c.maintenance_free_months === 1 ? '' : 's'} free (first invoice ${formatDate(addMonths(c.maintenance_start, c.maintenance_free_months))})`);
  }
  if (c.maintenance_min_months) parts.push(`locked in for ${c.maintenance_min_months} months`);
  return parts.join(' · ');
}

function viewEmbed(ctx, c) {
  const { payments, paid } = summary(ctx, c);
  const scheduled = payments.reduce((s, p) => s + p.amount_usd, 0);
  const lines = payments.map((p) => `\`${payNo(p.id)}\` ${formatDate(p.due_date)} · ${usd(p.amount_usd)}${p.label ? ` · ${p.label}` : ''} · ${p.paid_at ? `✅ paid ${formatDate(p.paid_at)}` : '⏳ due'}`);
  return new EmbedBuilder()
    .setTitle(`🏥 ${c.name}`).setColor(c.status === 'ended' ? COLORS.slate : COLORS.teal)
    .addFields(
      { name: 'Status', value: c.status, inline: true },
      { name: 'Contract', value: c.price_usd != null ? usd(c.price_usd) : '—', inline: true },
      { name: 'Received', value: `${usd(paid)}${c.price_usd != null ? ` of ${usd(c.price_usd)}` : ''}`, inline: true },
      { name: 'Services', value: c.services || '—', inline: true },
      { name: 'Secured by', value: c.secured_by || '—', inline: true },
      { name: 'Address', value: c.address || '—', inline: true },
      { name: `Payments (${usd(scheduled)} scheduled)`, value: (lines.join('\n') || 'None yet. Use `/client installment`.').slice(0, 1024), inline: false },
      { name: 'Maintenance', value: maintenanceText(c), inline: false },
      { name: 'Notes', value: (c.notes || '—').slice(0, 1024), inline: false },
    );
}

function list(interaction, ctx) {
  const rows = ctx.db.prepare('SELECT * FROM clients ORDER BY status = \'ended\', created_at').all();
  if (!rows.length) return interaction.reply(ephemeral('No clients yet. Add one with `/client add`.'));
  const lines = rows.map((c) => {
    const { paid, next } = summary(ctx, c);
    const nextText = next ? ` · next ${usd(next.amount_usd)} on ${formatDate(next.due_date)}` : '';
    return `• **${c.name}** · ${c.status} · ${usd(paid)}${c.price_usd != null ? ` of ${usd(c.price_usd)}` : ''} received${nextText}`;
  });
  return interaction.reply(ephemeral(lines.join('\n').slice(0, 1990)));
}

async function add(interaction, ctx) {
  const o = interaction.options;
  const fields = {
    name: o.getString('name').trim(), services: o.getString('services').trim(), price: o.getNumber('price'),
    address: o.getString('address')?.trim() || null, securedBy: o.getString('secured_by')?.trim() || null, status: o.getString('status') ?? 'confirmed',
  };
  if ([fields.name, fields.services, fields.address, fields.securedBy].some((t) => t && containsSensitive(t))) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  if (findClient(ctx, fields.name)) return interaction.reply(ephemeral(`**${fields.name}** is already a client. See \`/client view\`.`));
  ctx.db.prepare('INSERT INTO clients (name, address, services, price_usd, status, secured_by, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(fields.name, fields.address, fields.services, fields.price, fields.status, fields.securedBy, interaction.user.id);
  await audit(ctx, {
    title: 'Client added', color: COLORS.green, user: interaction.user,
    fields: [{ name: 'Client', value: fields.name }, { name: 'Contract', value: usd(fields.price) }, { name: 'Status', value: fields.status }],
  });
  return interaction.reply(ephemeral(`Added **${fields.name}** (${fields.services}, ${usd(fields.price)}). Next: \`/client installment\` and \`/client maintenance\`.`));
}

async function setStatus(interaction, ctx, c) {
  const status = interaction.options.getString('status');
  ctx.db.prepare('UPDATE clients SET status = ? WHERE id = ?').run(status, c.id);
  await audit(ctx, { title: 'Client status changed', user: interaction.user, fields: [{ name: 'Client', value: c.name }, { name: 'From', value: c.status }, { name: 'To', value: status }] });
  return interaction.reply(ephemeral(`**${c.name}** is now **${status}**.`));
}

async function addInstallment(interaction, ctx, c) {
  const o = interaction.options;
  const due = o.getString('due_date');
  const amount = o.getNumber('amount');
  const label = o.getString('label')?.trim() || null;
  if (!validDate(due)) return interaction.reply(ephemeral('Due date must be a real date like 2026-11-15.'));
  if (label && containsSensitive(label)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  const { lastInsertRowid } = ctx.db.prepare('INSERT INTO client_payments (client_id, label, due_date, amount_usd, recorded_by) VALUES (?, ?, ?, ?, ?)')
    .run(c.id, label, due, amount, interaction.user.id);
  await audit(ctx, {
    title: 'Client payment scheduled', user: interaction.user,
    fields: [{ name: 'Client', value: c.name }, { name: 'Payment', value: `${payNo(lastInsertRowid)} ${usd(amount)}` }, { name: 'Due', value: due }],
  });
  return interaction.reply(ephemeral(`Scheduled \`${payNo(lastInsertRowid)}\`: ${usd(amount)} from **${c.name}** due ${formatDate(due)}. Finance gets reminders 3 days before, on the day, and a week late if it's still unpaid.`));
}

async function markPaid(interaction, ctx) {
  const id = interaction.options.getInteger('payment');
  const date = interaction.options.getString('date') ?? todayIn(ctx.config.timezone);
  if (!validDate(date)) return interaction.reply(ephemeral('Date must be a real date like 2026-11-15.'));
  const p = ctx.db.prepare('SELECT p.*, c.name FROM client_payments p JOIN clients c ON c.id = p.client_id WHERE p.id = ?').get(id);
  if (!p) return interaction.reply(ephemeral(`There's no payment \`${payNo(id)}\`. Check \`/client view\`.`));
  if (p.paid_at) return interaction.reply(ephemeral(`\`${payNo(id)}\` was already marked paid on ${formatDate(p.paid_at)}.`));
  ctx.db.prepare('UPDATE client_payments SET paid_at = ?, recorded_by = ? WHERE id = ?').run(date, interaction.user.id, id);
  await audit(ctx, {
    title: 'Client payment received', color: COLORS.green, user: interaction.user,
    fields: [{ name: 'Client', value: p.name }, { name: 'Payment', value: `${payNo(id)} ${usd(p.amount_usd)}` }, { name: 'Received', value: date }],
  });
  return interaction.reply(ephemeral(`Marked \`${payNo(id)}\` (${usd(p.amount_usd)} from **${p.name}**) as received on ${formatDate(date)}.`));
}

async function setMaintenance(interaction, ctx, c) {
  const o = interaction.options;
  const start = o.getString('start');
  if (!validDate(start)) return interaction.reply(ephemeral('Start must be a real date like 2026-12-01.'));
  const terms = { monthly: o.getNumber('monthly'), min: o.getInteger('min_months') ?? 0, free: o.getInteger('free_months') ?? 0 };
  ctx.db.prepare('UPDATE clients SET maintenance_usd = ?, maintenance_start = ?, maintenance_min_months = ?, maintenance_free_months = ? WHERE id = ?')
    .run(terms.monthly, start, terms.min, terms.free, c.id);
  const updated = { ...c, maintenance_usd: terms.monthly, maintenance_start: start, maintenance_min_months: terms.min, maintenance_free_months: terms.free };
  await audit(ctx, { title: 'Client maintenance set', user: interaction.user, fields: [{ name: 'Client', value: c.name }, { name: 'Terms', value: maintenanceText(updated), inline: false }] });
  return interaction.reply(ephemeral(`**${c.name}** maintenance: ${maintenanceText(updated)}. Finance is reminded on each invoice date.`));
}

async function setNote(interaction, ctx, c) {
  const text = interaction.options.getString('text').trim();
  if (containsSensitive(text)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  ctx.db.prepare('UPDATE clients SET notes = ? WHERE id = ?').run(text, c.id);
  await audit(ctx, { title: 'Client notes updated', user: interaction.user, fields: [{ name: 'Client', value: c.name }] });
  return interaction.reply(ephemeral(`Updated the notes for **${c.name}**.`));
}

// ---- Daily reminders to Finance

const label = (p) => `${p.label ? `${p.label} ` : ''}(\`${payNo(p.id)}\`, ${usd(p.amount_usd)})`;
export function paymentText({ payment: p, kind }, clientName) {
  if (kind === 'soon') return `🧾 **${clientName}** payment ${label(p)} is due **${formatDate(p.due_date)}** (in 3 days).`;
  if (kind === 'today') return `🧾 Today: **${clientName}** payment ${label(p)} is due. Mark it received with \`/client paid payment:${p.id}\`.`;
  return `⚠️ **${clientName}** payment ${label(p)} was due ${formatDate(p.due_date)} and still isn't marked received.`;
}
export function invoiceText(client, inv) {
  const lock = inv.lockedIn && client.maintenance_min_months ? `, month ${inv.month} of the ${client.maintenance_min_months}-month minimum` : '';
  return `🧾 Invoice **${client.name}** ${usd(inv.amount)} for ${monthName(inv.date)} maintenance${lock}.`;
}

export async function dailyCheck(ctx, today = todayIn(ctx.config.timezone)) {
  const { channel, role } = cfgOf(ctx);
  const post = (key, text) => remindOnce(ctx, key, () => postTo(ctx, channel, role, text))
    .catch((e) => botLog(ctx, `⚠️ client reminder ${key}: ${e.message}`));

  const unpaid = ctx.db.prepare(`SELECT p.*, c.name AS client_name FROM client_payments p JOIN clients c ON c.id = p.client_id
    WHERE p.paid_at IS NULL AND c.status != 'ended'`).all();
  for (const r of paymentReminders(unpaid, today)) await post(`client-pay:${r.payment.id}:${r.kind}`, paymentText(r, r.payment.client_name));

  for (const client of ctx.db.prepare("SELECT * FROM clients WHERE status != 'ended'").all()) {
    for (const inv of maintenanceInvoices(client, today, today)) await post(`client-maint:${client.id}:${inv.date}`, invoiceText(client, inv));
  }
}

let task;
export default {
  name: 'clients',
  commands,

  async init(ctx) {
    const added = seedClients(ctx.db, cfgOf(ctx).seed);
    if (added) await botLog(ctx, `ℹ️ Added ${added} client${added === 1 ? '' : 's'} from config.clients.seed.`);
    const { reminderHour } = cfgOf(ctx);
    const run = () => dailyCheck(ctx).catch((e) => botLog(ctx, `⚠️ client daily check: ${e.message}`));
    task = cron.schedule(`0 ${reminderHour} * * *`, run, { timezone: ctx.config.timezone });
    if (hourIn(ctx.config.timezone) >= reminderHour) await run();
  },

  async command(interaction, ctx) {
    if (!canManage(ctx, interaction.member)) return interaction.reply(ephemeral('Only Finance, Leadership and Sales can use /client.'));
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') return list(interaction, ctx);
    if (sub === 'add') return add(interaction, ctx);
    if (sub === 'paid') return markPaid(interaction, ctx);
    const c = findClient(ctx, interaction.options.getString('client'));
    if (!c) return interaction.reply(ephemeral('No client by that name. Check `/client list`.'));
    if (sub === 'view') return interaction.reply({ embeds: [viewEmbed(ctx, c)], flags: MessageFlags.Ephemeral });
    if (sub === 'status') return setStatus(interaction, ctx, c);
    if (sub === 'installment') return addInstallment(interaction, ctx, c);
    if (sub === 'maintenance') return setMaintenance(interaction, ctx, c);
    if (sub === 'note') return setNote(interaction, ctx, c);
    return undefined;
  },

  async autocomplete(interaction, ctx) {
    if (!canManage(ctx, interaction.member)) return interaction.respond([]);
    const typed = interaction.options.getFocused().trim();
    const rows = ctx.db.prepare("SELECT name FROM clients WHERE name LIKE ? ESCAPE '\\' ORDER BY status = 'ended', name LIMIT 25")
      .all(`%${typed.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    return interaction.respond(rows.map((r) => ({ name: r.name, value: r.name })));
  },

  stop() {
    task?.stop();
  },
};
