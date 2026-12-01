import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, LabelBuilder, MessageFlags, ModalBuilder,
  SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, ThreadAutoArchiveDuration,
} from 'discord.js';
import { audit, COLORS } from '../lib/log.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { todayIn } from '../lib/schedule.js';

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

const DOCUMENTS = [
  { value: 'w2', label: 'W-2 copy', finance: true },
  { value: 'paystub', label: 'Pay stub', finance: true },
  { value: 'verification', label: 'Employment verification letter' },
  { value: 'benefits', label: 'Benefits document' },
  { value: 'other', label: 'Other' },
];
const SEVERITY = ['Low', 'Medium', 'High', 'Critical'];
const PHI = ['Yes', 'No', 'Not sure'];
const TICKET_CATEGORIES = ['Account or password', 'Email', 'Laptop or device', 'Software or app access', 'Other'];
const TICKET_URGENCY = [
  { value: 'Low', label: 'Low: no rush', color: COLORS.blue },
  { value: 'Medium', label: 'Medium: slowing me down', color: COLORS.amber },
  { value: 'High', label: 'High: I can\'t work', color: COLORS.coral },
];

// Private threads need the member to see the parent channel, which comes with onboarding.
const onboarded = (ctx, member) => ctx.isStaff(member, ['employee', 'contractor']);
const NOT_ONBOARDED = 'Finish onboarding first. If it\'s urgent, tell whoever invited you right away.';

const commands = [
  new SlashCommandBuilder().setName('report-incident').setDescription('Privately report a privacy or security incident to Compliance'),
  new SlashCommandBuilder().setName('it-ticket').setDescription('Get help with an account, email, device or app in a private thread with IT'),
].map((c) => c.toJSON());

const select = (id, options, placeholder) => new StringSelectMenuBuilder()
  .setCustomId(id).setPlaceholder(placeholder)
  .addOptions(options.map((o) => (typeof o === 'string' ? { label: o, value: o } : { label: o.label, value: o.value })));
const text = (id, style, max, required = true) => new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required);

const documentModal = () => new ModalBuilder().setCustomId('requests:docform').setTitle('Document request').addLabelComponents(
  new LabelBuilder().setLabel('Document').setStringSelectMenuComponent(select('type', DOCUMENTS, 'What do you need?')),
  new LabelBuilder().setLabel('Details').setDescription('Year, pay period, or who it is for. No SSNs or bank details.')
    .setTextInputComponent(text('details', TextInputStyle.Paragraph, 500, false)),
);

const incidentModal = () => new ModalBuilder().setCustomId('requests:incidentform').setTitle('Report an incident').addLabelComponents(
  new LabelBuilder().setLabel('What happened, in one line').setTextInputComponent(text('summary', TextInputStyle.Short, 90)),
  new LabelBuilder().setLabel('Details').setDescription('When, where, who noticed. Describe PHI ("name on a label"); don\'t copy it.')
    .setTextInputComponent(text('details', TextInputStyle.Paragraph, 1500)),
  new LabelBuilder().setLabel('Severity').setStringSelectMenuComponent(select('severity', SEVERITY, 'How bad is it?')),
  new LabelBuilder().setLabel('Could patient information be involved?').setStringSelectMenuComponent(select('phi', PHI, 'Choose one')),
);

const ticketModal = () => new ModalBuilder().setCustomId('requests:ticketform').setTitle('IT ticket').addLabelComponents(
  new LabelBuilder().setLabel('What do you need help with?').setDescription('Lost device or suspicious login? Use /report-incident instead.')
    .setTextInputComponent(text('summary', TextInputStyle.Short, 90)),
  new LabelBuilder().setLabel('Details').setDescription('What you tried, any error message. Never include passwords or PHI.')
    .setTextInputComponent(text('details', TextInputStyle.Paragraph, 1500)),
  new LabelBuilder().setLabel('Category').setStringSelectMenuComponent(select('category', TICKET_CATEGORIES, 'What is it about?')),
  new LabelBuilder().setLabel('Urgency').setStringSelectMenuComponent(select('urgency', TICKET_URGENCY, 'How much is it blocking you?')),
);

// A private thread that only `member`, `staff` (user IDs) and staff with Manage Threads on the
// channel can see.
async function openPrivateThread(ctx, { channelKey, name, member, embed, components = [], staff = [] }) {
  const channel = await ctx.channel(channelKey);
  const thread = await channel.threads.create({
    name: name.slice(0, 100),
    type: ChannelType.PrivateThread,
    invitable: false,
    autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
    reason: `Private request for ${member.user.username}`,
  });
  const people = [...new Set([member.id, ...staff])];
  for (const id of people) await thread.members.add(id);
  await thread.send({ content: people.map((id) => `<@${id}>`).join(' '), embeds: [embed], components, allowedMentions: { users: people } });
  return thread;
}

async function notify(ctx, channelKey, content, roleKeys = []) {
  const roles = roleKeys.map((k) => ctx.ids.role(k)).filter(Boolean);
  const channel = await ctx.channel(channelKey);
  await channel.send({ content, allowedMentions: { roles } });
}

async function submitDocument(interaction, ctx) {
  const type = DOCUMENTS.find((d) => d.value === interaction.fields.getStringSelectValues('type')[0]);
  const details = interaction.fields.getTextInputValue('details').trim();
  if (containsSensitive(details)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const embed = new EmbedBuilder()
    .setTitle(`📄 ${type.label}`).setColor(COLORS.blue)
    .setDescription(`${details || '_No details given._'}\n\nHR${type.finance ? ' or Finance' : ''} will reply here and send the document through a **secure link**, not as a Discord upload.`)
    .setTimestamp();
  const thread = await openPrivateThread(ctx, {
    channelKey: 'document-requests', name: `${type.label} · ${interaction.member.displayName}`, member: interaction.member, embed,
  });
  const line = `📄 New document request from <@${interaction.user.id}> (**${type.label}**): ${thread.url}`;
  await notify(ctx, 'hr-team', line, ['hr']);
  if (type.finance) await notify(ctx, 'finance-team', line, ['finance']);
  return interaction.editReply(`Request opened: ${thread.url}`);
}

async function submitIncident(interaction, ctx) {
  const summary = interaction.fields.getTextInputValue('summary').trim();
  const details = interaction.fields.getTextInputValue('details').trim();
  const severity = interaction.fields.getStringSelectValues('severity')[0];
  const phi = interaction.fields.getStringSelectValues('phi')[0];
  if (containsSensitive(summary) || containsSensitive(details)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const urgent = severity === 'High' || severity === 'Critical';
  const embed = new EmbedBuilder()
    .setTitle(`🛡️ ${summary}`).setColor(urgent ? COLORS.coral : COLORS.amber)
    .setDescription(details)
    .addFields(
      { name: 'Severity', value: severity, inline: true },
      { name: 'Patient info involved?', value: phi, inline: true },
      { name: 'Reported by', value: `<@${interaction.user.id}>`, inline: true },
    )
    .setFooter({ text: 'Compliance will follow up in this thread. Add anything you remember, but describe PHI rather than copying it.' })
    .setTimestamp();
  const thread = await openPrivateThread(ctx, {
    channelKey: 'incident-reports', name: `incident ${todayIn(ctx.config.timezone)} · ${summary}`, member: interaction.member, embed,
  });

  let content = `🛡️ <@&${ctx.ids.role('compliance')}> New incident (**${severity}**) from <@${interaction.user.id}>: ${thread.url}`;
  if (urgent) content += `\n<@&${ctx.ids.role('leadership')}> this one is marked ${severity}.`;
  if (phi !== 'No') {
    content += '\n⚠️ Patient information may be involved. Start a HIPAA breach risk assessment. If it is a breach, notices are due without unreasonable delay and no later than 60 days after discovery.';
  }
  await notify(ctx, 'compliance-team', content, urgent ? ['compliance', 'leadership'] : ['compliance']);
  await audit(ctx, {
    title: 'Incident reported', color: urgent ? COLORS.coral : COLORS.amber, user: interaction.user,
    fields: [{ name: 'Severity', value: severity }, { name: 'PHI possible', value: phi }, { name: 'Thread', value: thread.url }],
  });
  return interaction.editReply(`Thank you. Compliance has your report: ${thread.url}`);
}

const ticketName = (id) => `IT-${String(id).padStart(4, '0')}`;
const ticketOf = (ctx, id) => ctx.db.prepare('SELECT * FROM it_tickets WHERE id = ?').get(id);
const handlerIds = (ctx) => ctx.config.tickets.handlers.flatMap((key) => ctx.layout.people.filter((p) => p.key === key).map((p) => p.discordId));
const isTicketHandler = (ctx, member) => ctx.isStaff(member) || handlerIds(ctx).includes(member.id);

const ticketButtons = (id, claimedBy = null) => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`requests:ticketclaim:${id}`).setEmoji('✋')
    .setLabel(claimedBy ? `Claimed by ${claimedBy}`.slice(0, 80) : 'Claim')
    .setStyle(claimedBy ? ButtonStyle.Secondary : ButtonStyle.Primary),
  new ButtonBuilder().setCustomId(`requests:ticketresolve:${id}`).setEmoji('✅').setLabel('Resolve').setStyle(ButtonStyle.Success),
)];

async function submitTicket(interaction, ctx) {
  const summary = interaction.fields.getTextInputValue('summary').trim();
  const details = interaction.fields.getTextInputValue('details').trim();
  const category = interaction.fields.getStringSelectValues('category')[0];
  const urgency = TICKET_URGENCY.find((u) => u.value === interaction.fields.getStringSelectValues('urgency')[0]);
  if (containsSensitive(summary) || containsSensitive(details)) return interaction.reply(ephemeral(SENSITIVE_WARNING));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const id = Number(ctx.db.prepare('INSERT INTO it_tickets (user_id, summary, category, urgency) VALUES (?, ?, ?, ?)')
    .run(interaction.user.id, summary, category, urgency.value).lastInsertRowid);
  const embed = new EmbedBuilder()
    .setTitle(`🎫 ${ticketName(id)}: ${summary}`).setColor(urgency.color)
    .setDescription(details)
    .addFields(
      { name: 'Category', value: category, inline: true },
      { name: 'Urgency', value: urgency.value, inline: true },
      { name: 'Opened by', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Status', value: 'Open', inline: true },
    )
    .setFooter({ text: 'Follow up in this thread. Never post passwords or PHI here.' })
    .setTimestamp();
  let thread;
  try {
    thread = await openPrivateThread(ctx, {
      channelKey: ctx.config.tickets.channel, name: `${ticketName(id)} · ${summary}`, member: interaction.member,
      embed, components: ticketButtons(id), staff: handlerIds(ctx),
    });
  } catch (err) {
    // Nobody can see it, so don't keep a ticket that looks open.
    ctx.db.prepare('DELETE FROM it_tickets WHERE id = ?').run(id);
    throw err;
  }
  ctx.db.prepare('UPDATE it_tickets SET thread_id = ? WHERE id = ?').run(thread.id, id);
  return interaction.editReply(`${ticketName(id)} is open: ${thread.url}`);
}

// A week of quiet archives a thread, and its messages can't be edited until it's unarchived.
async function updateTicketCard(interaction, status, { color, components }) {
  await interaction.deferUpdate();
  if (interaction.channel.archived) await interaction.channel.setArchived(false);
  const embed = EmbedBuilder.from(interaction.message.embeds[0]);
  embed.setFields(embed.data.fields.map((f) => (f.name === 'Status' ? { ...f, value: status } : f)));
  if (color) embed.setColor(color);
  await interaction.editReply({ embeds: [embed], components });
}

async function claimTicket(interaction, ctx, id) {
  if (!isTicketHandler(ctx, interaction.member)) return interaction.reply(ephemeral('Only IT can claim a ticket.'));
  const ticket = ticketOf(ctx, id);
  if (!ticket || ticket.status === 'resolved') return interaction.reply(ephemeral('This ticket is already resolved.'));
  ctx.db.prepare("UPDATE it_tickets SET status = 'claimed', claimed_by = ? WHERE id = ?").run(interaction.user.id, id);
  return updateTicketCard(interaction, `Claimed by <@${interaction.user.id}>`, { components: ticketButtons(id, interaction.member.displayName) });
}

async function resolveTicket(interaction, ctx, id) {
  const ticket = ticketOf(ctx, id);
  if (!ticket) return interaction.reply(ephemeral('This ticket no longer exists.'));
  if (!isTicketHandler(ctx, interaction.member) && ticket.user_id !== interaction.user.id) {
    return interaction.reply(ephemeral('Only IT or the person who opened this ticket can resolve it.'));
  }
  if (ticket.status === 'resolved') return interaction.reply(ephemeral('This ticket is already resolved.'));
  ctx.db.prepare("UPDATE it_tickets SET status = 'resolved', resolved_by = ?, resolved_at = datetime('now') WHERE id = ?").run(interaction.user.id, id);
  await updateTicketCard(interaction, `Resolved by <@${interaction.user.id}>`, { color: COLORS.green, components: [] });
  await interaction.channel.send({
    content: `✅ <@${ticket.user_id}> ${ticketName(id)} is resolved. If it isn't fixed, reply here or run \`/it-ticket\`.`,
    allowedMentions: { users: [ticket.user_id] },
  });
  return interaction.channel.setArchived(true, `${ticketName(id)} resolved`);
}

export default {
  name: 'requests',
  commands,
  async command(interaction, ctx) {
    if (!onboarded(ctx, interaction.member)) return interaction.reply(ephemeral(NOT_ONBOARDED));
    return interaction.showModal(interaction.commandName === 'it-ticket' ? ticketModal() : incidentModal());
  },
  async component(interaction, ctx, action, args = []) {
    switch (action) {
      case 'document': return interaction.showModal(documentModal());
      case 'docform': return submitDocument(interaction, ctx);
      case 'incident':
        if (!onboarded(ctx, interaction.member)) return interaction.reply(ephemeral(NOT_ONBOARDED));
        return interaction.showModal(incidentModal());
      case 'incidentform': return submitIncident(interaction, ctx);
      case 'ticket':
        if (!onboarded(ctx, interaction.member)) return interaction.reply(ephemeral(NOT_ONBOARDED));
        return interaction.showModal(ticketModal());
      case 'ticketform': return submitTicket(interaction, ctx);
      case 'ticketclaim': return claimTicket(interaction, ctx, Number(args[0]));
      case 'ticketresolve': return resolveTicket(interaction, ctx, Number(args[0]));
      default: return undefined;
    }
  },
};
