import { readFileSync } from 'node:fs';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, Events, LabelBuilder, MessageFlags,
  ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder, TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { audit, botLog, COLORS, ts } from '../lib/log.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { todayIn } from '../lib/schedule.js';

const CHECKLIST = new URL('../../config/content/onboarding-checklist.md', import.meta.url);
const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, ...extra });

const POLICY = [
  '**Before you start: the AYC no-PHI and acceptable-use policy**',
  '• Never post patient information anywhere in this server: names, addresses, phone numbers, dates of birth, medications, Rx numbers, or photos of labels and paperwork.',
  '• Never post SSNs, bank details or tax forms. HR and Finance use secure links.',
  '• Use this server for AYC work, keep it professional, and report incidents right away.',
  '• Messages may be reviewed for compliance.',
  '',
  'Press **I agree** to continue.',
].join('\n');

const commands = [
  new SlashCommandBuilder()
    .setName('invite').setDescription('Invite people to the AYC server')
    .setDefaultMemberPermissions(PermissionFlagsBits.CreateInstantInvite)
    .addSubcommand((s) => s
      .setName('new-hire').setDescription('Single-use invite for one new hire')
      .addStringOption((o) => o.setName('for').setDescription('Who it is for (kept in the audit log)').setMaxLength(80))),
  new SlashCommandBuilder()
    .setName('offboard').setDescription('Remove someone who is leaving AYC')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
    .addUserOption((o) => o.setName('member').setDescription('Who is leaving').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why they are leaving').setRequired(true).addChoices(
      { name: 'Resigned', value: 'resigned' },
      { name: 'Terminated', value: 'terminated' },
      { name: 'Contract ended', value: 'contract-ended' },
    ))
    .addStringOption((o) => o.setName('last_day').setDescription('Last day worked, YYYY-MM-DD (default: today)').setMinLength(10).setMaxLength(10)),
].map((c) => c.toJSON());

// Invite code -> { uses, expiresAt }, to work out which invite a new member used.
let inviteCache = new Map();
// Last form answers per user, so a correction doesn't mean retyping everything.
const drafts = new Map();
// `${actorId}:${targetId}` -> pending /offboard awaiting confirmation.
const pendingOffboards = new Map();

const cacheEntry = (inv) => [inv.code, { uses: inv.uses ?? 0, expiresAt: inv.expiresTimestamp }];

async function refreshInvites(ctx) {
  const fresh = await ctx.guild.invites.fetch().catch(() => null);
  if (!fresh) return null;
  const now = Date.now();
  const used = [];
  for (const [code, old] of inviteCache) {
    const inv = fresh.get(code);
    // A single-use invite disappears once used, so "gone and not expired" counts as used.
    if (inv ? (inv.uses ?? 0) > old.uses : !(old.expiresAt && old.expiresAt < now)) used.push(code);
  }
  inviteCache = new Map(fresh.map(cacheEntry));
  return used.length === 1 ? used[0] : null;
}

async function onJoin(member, ctx) {
  if (member.guild.id !== ctx.guild.id || member.user.bot) return;
  const code = await refreshInvites(ctx);
  const invite = code ? ctx.db.prepare('SELECT * FROM invites WHERE code = ?').get(code) : null;
  if (invite) ctx.db.prepare("UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE code = ?").run(member.id, code);

  const pending = ctx.ids.role('pending');
  if (pending) await member.roles.add(pending, 'Joined: onboarding pending').catch((e) => botLog(ctx, `⚠️ Couldn't give ${member.user.username} the Pending role: ${e.message}`));

  await audit(ctx, {
    title: 'Member joined', color: COLORS.blue, user: member.user,
    fields: [
      { name: 'Member', value: `<@${member.id}>` },
      { name: 'Account created', value: ts(member.user.createdAt, 'R') },
      { name: 'Invite', value: code ? `\`${code}\`${invite ? ` by <@${invite.created_by}>${invite.note ? ` for ${invite.note}` : ''}` : ''}` : 'unknown' },
    ],
  });

  const startHere = ctx.ids.channel('start-here');
  await member.send(`Welcome to AYC IT Healthcare! To get set up, open <#${startHere}> and press **Start onboarding**.`).catch(() => {});
}

function onboardingModal(ctx, userId) {
  const d = drafts.get(userId) ?? {};
  const text = (id, label, { description, style = TextInputStyle.Short, required = true, min, max, placeholder } = {}) => {
    const input = new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required);
    if (min) input.setMinLength(min);
    if (max) input.setMaxLength(max);
    if (placeholder) input.setPlaceholder(placeholder);
    if (d[id]) input.setValue(d[id]);
    const labelled = new LabelBuilder().setLabel(label).setTextInputComponent(input);
    if (description) labelled.setDescription(description);
    return labelled;
  };
  const departments = new StringSelectMenuBuilder()
    .setCustomId('department').setPlaceholder('Choose your department')
    .addOptions(ctx.layout.departments.map((dep) => ({
      label: dep.label, value: dep.roleKey, description: dep.description, default: d.department === dep.roleKey,
    })));

  return new ModalBuilder()
    .setCustomId(`onboarding:form:${Date.now()}`)
    .setTitle('AYC IT Healthcare onboarding')
    .addLabelComponents(
      text('name', 'Full name', { min: 2, max: 60 }),
      text('title', 'Job title', { max: 40, placeholder: 'Pharmacy Technician', description: 'As it should appear next to your name' }),
      new LabelBuilder().setLabel('Department').setStringSelectMenuComponent(departments),
      text('start', 'Start date', { min: 10, max: 10, placeholder: todayIn(ctx.config.timezone), description: 'YYYY-MM-DD' }),
      text('email', 'Work email (if you have one yet)', {
        required: false, max: 100, placeholder: `you@${ctx.config.onboarding.emailDomain}`,
        description: `Must end in @${ctx.config.onboarding.emailDomain}`,
      }),
    );
}

const isOnboarded = (ctx, member) => ctx.hasRole(member, 'employee', 'contractor');
const pendingRequest = (ctx, userId) => ctx.db.prepare("SELECT * FROM onboarding_requests WHERE user_id = ? AND status = 'pending'").get(userId);

async function start(interaction, ctx) {
  if (isOnboarded(ctx, interaction.member)) return interaction.reply(ephemeral("You're already onboarded. 🎉"));
  if (pendingRequest(ctx, interaction.user.id)) {
    return interaction.reply(ephemeral('Your request is with HR. You\'ll get a DM when it\'s approved.'));
  }
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('onboarding:agree').setLabel('I agree').setStyle(ButtonStyle.Success),
  );
  return interaction.reply(ephemeral(POLICY, { components: [row] }));
}

async function submitForm(interaction, ctx, acceptedAtMs) {
  const f = interaction.fields;
  const answers = {
    name: f.getTextInputValue('name').trim().replace(/\s+/g, ' '),
    title: f.getTextInputValue('title').trim().replace(/\s+/g, ' '),
    start: f.getTextInputValue('start').trim(),
    email: f.getTextInputValue('email').trim().toLowerCase(),
    department: f.getStringSelectValues('department')[0],
  };
  drafts.set(interaction.user.id, answers);

  const problems = [];
  const domain = ctx.config.onboarding.emailDomain.replace('.', '\\.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(answers.start) || Number.isNaN(Date.parse(`${answers.start}T00:00:00Z`))) {
    problems.push('Start date must look like 2026-10-19.');
  }
  if (answers.email && !new RegExp(`^[^@\\s]+@${domain}$`).test(answers.email)) {
    problems.push(`Work email must end in @${ctx.config.onboarding.emailDomain} (or leave it blank).`);
  }
  if (Object.values(answers).some(containsSensitive)) problems.push(SENSITIVE_WARNING);
  if (problems.length) {
    const retry = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('onboarding:agree').setLabel('Fix and resubmit').setStyle(ButtonStyle.Primary),
    );
    return interaction.reply(ephemeral(`Almost there:\n• ${problems.join('\n• ')}`, { components: [retry] }));
  }
  if (pendingRequest(ctx, interaction.user.id)) return interaction.reply(ephemeral('Your request is already with HR.'));

  const acceptedAt = new Date(Number(acceptedAtMs) || Date.now()).toISOString();
  const { lastInsertRowid: id } = ctx.db.prepare(`
    INSERT INTO onboarding_requests (user_id, full_name, email, title, start_date, department, policy_accepted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(interaction.user.id, answers.name, answers.email || null, answers.title, answers.start, answers.department, acceptedAt);

  const dept = ctx.layout.departments.find((d) => d.roleKey === answers.department);
  const embed = new EmbedBuilder()
    .setTitle('New hire request').setColor(COLORS.amber)
    .addFields(
      { name: 'Name', value: answers.name, inline: true },
      { name: 'Job title', value: answers.title, inline: true },
      { name: 'Department', value: dept?.label ?? answers.department, inline: true },
      { name: 'Start date', value: answers.start, inline: true },
      { name: 'Work email', value: answers.email || '—', inline: true },
      { name: 'Discord', value: `<@${interaction.user.id}> (${interaction.user.username})`, inline: true },
      { name: 'Policy accepted', value: ts(acceptedAt), inline: false },
    )
    .setFooter({ text: `Request #${id}` }).setTimestamp();
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`onboarding:approve:${id}:employee`).setLabel('Approve as employee').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`onboarding:approve:${id}:contractor`).setLabel('Approve as contractor').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`onboarding:deny:${id}`).setLabel('Deny').setStyle(ButtonStyle.Danger),
  );
  const hr = ctx.ids.role('hr');
  const approvals = await ctx.channel('onboarding-approvals');
  const card = await approvals.send({
    content: hr ? `<@&${hr}> new onboarding request` : 'New onboarding request',
    embeds: [embed], components: [buttons], allowedMentions: { roles: hr ? [hr] : [] },
  });
  ctx.db.prepare('UPDATE onboarding_requests SET approval_message_id = ? WHERE id = ?').run(card.id, id);
  drafts.delete(interaction.user.id);
  return interaction.reply(ephemeral("Thanks! HR has your request. You'll get a DM with your day-one checklist when you're approved."));
}

const canApprove = (ctx, member) => ctx.isStaff(member, ctx.config.onboarding.approverRoles);

function decidedCard(message, { color, field }) {
  const embed = EmbedBuilder.from(message.embeds[0]).setColor(color).addFields(field);
  return { embeds: [embed], components: [] };
}

async function approve(interaction, ctx, id, memberType) {
  if (!canApprove(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR or Leadership can approve new hires.'));
  const req = ctx.db.prepare('SELECT * FROM onboarding_requests WHERE id = ?').get(id);
  if (!req || req.status !== 'pending') return interaction.reply(ephemeral('This request was already handled.'));
  if (req.department === 'leadership' && !ctx.isStaff(interaction.member, ['leadership'])) {
    return interaction.reply(ephemeral('Only a member of Leadership can approve someone into Leadership.'));
  }
  await interaction.deferUpdate();

  const member = await ctx.guild.members.fetch(req.user_id).catch(() => null);
  if (!member) {
    ctx.db.prepare("UPDATE onboarding_requests SET status = 'left', decided_by = ?, decided_at = datetime('now') WHERE id = ?").run(interaction.user.id, id);
    return interaction.editReply(decidedCard(interaction.message, {
      color: COLORS.slate, field: { name: 'Closed', value: 'They left the server before approval.' },
    }));
  }

  const add = [ctx.ids.role(memberType), ctx.ids.role(req.department)].filter(Boolean);
  await member.roles.add(add, `Onboarding approved by ${interaction.user.username}`);
  const pending = ctx.ids.role('pending');
  if (pending && member.roles.cache.has(pending)) await member.roles.remove(pending, 'Onboarding approved');
  const nick = `${req.full_name} | ${req.title}`;
  await member.setNickname(nick.length <= 32 ? nick : req.full_name.slice(0, 32), 'Onboarding').catch(() => {});

  ctx.db.prepare("UPDATE onboarding_requests SET status = 'approved', member_type = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?")
    .run(memberType, interaction.user.id, id);

  const dept = ctx.layout.departments.find((d) => d.roleKey === req.department)?.label ?? req.department;
  const checklist = ctx.render(readFileSync(CHECKLIST, 'utf8').replace(/\r\n/g, '\n'), { name: req.full_name.split(' ')[0], title: req.title, department: dept, startDate: req.start_date });
  const dmOk = await member.send(checklist).then(() => true, () => false);

  const general = await ctx.channel('general');
  await general.send({
    content: `👋 Please welcome <@${member.id}>, joining **${dept}** as **${req.title}**!`,
    allowedMentions: { users: [member.id] },
  });

  await interaction.editReply(decidedCard(interaction.message, {
    color: COLORS.green,
    field: {
      name: 'Approved',
      value: `As ${memberType} by <@${interaction.user.id}> ${ts(new Date(), 'R')}${dmOk ? '' : '\n⚠️ Their DMs are closed, so send them the checklist yourself.'}`,
    },
  }));
  await audit(ctx, {
    title: 'Onboarding approved', color: COLORS.green, user: member.user,
    fields: [
      { name: 'Member', value: `<@${member.id}>` },
      { name: 'As', value: `${memberType} · ${dept}` },
      { name: 'Approved by', value: `<@${interaction.user.id}>` },
    ],
  });
}

async function denyPrompt(interaction, ctx, id) {
  if (!canApprove(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR or Leadership can deny requests.'));
  const modal = new ModalBuilder().setCustomId(`onboarding:denyform:${id}`).setTitle('Deny onboarding request').addLabelComponents(
    new LabelBuilder()
      .setLabel('What needs to change?')
      .setDescription('Sent to them by DM. They can fix it and submit again.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true)),
  );
  return interaction.showModal(modal);
}

async function deny(interaction, ctx, id) {
  const req = ctx.db.prepare('SELECT * FROM onboarding_requests WHERE id = ?').get(id);
  if (!req || req.status !== 'pending') return interaction.reply(ephemeral('This request was already handled.'));
  const reason = interaction.fields.getTextInputValue('reason').trim();
  ctx.db.prepare("UPDATE onboarding_requests SET status = 'denied', note = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?")
    .run(reason, interaction.user.id, id);

  const member = await ctx.guild.members.fetch(req.user_id).catch(() => null);
  const startHere = ctx.ids.channel('start-here');
  const dmOk = member
    ? await member.send(`Your AYC onboarding request needs a change:\n> ${reason.replace(/\n/g, '\n> ')}\n\nPress **Start onboarding** in <#${startHere}> to submit it again.`).then(() => true, () => false)
    : false;

  const update = decidedCard(interaction.message, {
    color: COLORS.coral,
    field: { name: 'Denied', value: `By <@${interaction.user.id}> ${ts(new Date(), 'R')}\n${reason}${dmOk ? '' : '\n⚠️ They could not be DMed.'}`.slice(0, 1024) },
  });
  return interaction.isFromMessage() ? interaction.update(update) : interaction.reply(ephemeral('Denied.'));
}

async function createInvite(interaction, ctx) {
  if (!ctx.isStaff(interaction.member, ['hr', 'leadership'])) return interaction.reply(ephemeral('Only HR and Leadership can invite new hires.'));
  const note = interaction.options.getString('for');
  const days = ctx.config.onboarding.inviteDays;
  const channel = await ctx.channel('start-here');
  const invite = await ctx.guild.invites.create(channel, {
    maxAge: days * 86_400, maxUses: 1, unique: true,
    reason: `New-hire invite by ${interaction.user.username}${note ? ` for ${note}` : ''}`,
  });
  ctx.db.prepare('INSERT INTO invites (code, created_by, note, expires_at) VALUES (?, ?, ?, ?)')
    .run(invite.code, interaction.user.id, note, invite.expiresAt?.toISOString() ?? null);
  inviteCache.set(...cacheEntry(invite));
  await audit(ctx, {
    title: 'New-hire invite created', user: interaction.user,
    fields: [{ name: 'Code', value: `\`${invite.code}\`` }, { name: 'For', value: note || '—' }, { name: 'Expires', value: ts(invite.expiresAt, 'R') }],
  });
  return interaction.reply(ephemeral(
    `Single-use invite${note ? ` for **${note}**` : ''}, expires ${ts(invite.expiresAt, 'R')}:\n${invite.url}\n\nSend it to them directly. They'll land in #start-here.`,
  ));
}

const FINAL_PAY = {
  terminated: 'California: final wages, including accrued unused vacation/PTO, are due **immediately** at termination (Labor Code §§201, 227.3).',
  resigned: 'California: final wages, including accrued unused vacation/PTO, are due within **72 hours**, or on the last day if they gave at least 72 hours\' notice (Labor Code §§202, 227.3).',
  'contract-ended': 'Contractor: pay the final invoice under their contract. California\'s final-paycheck rules don\'t apply.',
};
const REASON_LABEL = { resigned: 'Resigned', terminated: 'Terminated', 'contract-ended': 'Contract ended' };

async function offboardPrompt(interaction, ctx) {
  if (!canApprove(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR, Leadership or Admin can offboard people.'));
  const target = interaction.options.getMember('member');
  const reason = interaction.options.getString('reason');
  const lastDay = interaction.options.getString('last_day') ?? todayIn(ctx.config.timezone);
  if (!target) return interaction.reply(ephemeral("They're not in the server."));
  if (target.id === interaction.user.id) return interaction.reply(ephemeral("You can't offboard yourself."));
  if (target.id === ctx.guild.ownerId || target.user.bot) return interaction.reply(ephemeral("The server owner and bots can't be offboarded."));
  if (!target.kickable) return interaction.reply(ephemeral("Their role is above AYC Bot's, so the bot can't remove them. An admin has to do it by hand."));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return interaction.reply(ephemeral('Last day must look like 2026-10-19.'));

  pendingOffboards.set(`${interaction.user.id}:${target.id}`, { reason, lastDay, at: Date.now() });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`onboarding:offboard:${target.id}`).setLabel(`Offboard ${target.displayName}`.slice(0, 80)).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('onboarding:cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
  return interaction.reply(ephemeral(
    `Offboard <@${target.id}> (${REASON_LABEL[reason]}, last day ${lastDay})? This removes them from the server, and Finance gets a final-paycheck notice.`,
    { components: [row], allowedMentions: { parse: [] } },
  ));
}

async function offboard(interaction, ctx, targetId) {
  const key = `${interaction.user.id}:${targetId}`;
  const pending = pendingOffboards.get(key);
  pendingOffboards.delete(key);
  if (!pending || Date.now() - pending.at > 10 * 60_000) {
    return interaction.update({ content: 'That confirmation expired. Run /offboard again.', components: [] });
  }
  const target = await ctx.guild.members.fetch(targetId).catch(() => null);
  if (!target) return interaction.update({ content: "They've already left the server.", components: [] });

  const roles = target.roles.cache.filter((r) => r.id !== ctx.guild.id).map((r) => r.name).join(', ') || '—';
  await target.send('Your access to the AYC IT Healthcare Discord has ended. Thank you for your work. For final pay or document questions, contact HR.').catch(() => {});
  await target.kick(`Offboarded by ${interaction.user.username}: ${REASON_LABEL[pending.reason]}`);
  ctx.db.prepare("UPDATE onboarding_requests SET status = 'offboarded', note = ? WHERE user_id = ? AND status = 'approved'")
    .run(`${pending.reason}, last day ${pending.lastDay}`, targetId);

  const finance = ctx.ids.role('finance');
  const payroll = await ctx.channel('payroll-processing');
  await payroll.send({
    content: finance ? `<@&${finance}>` : undefined,
    allowedMentions: { roles: finance ? [finance] : [] },
    embeds: [new EmbedBuilder()
      .setTitle('Final paycheck needed').setColor(COLORS.amber)
      .addFields(
        { name: 'Who', value: `${target.displayName} (${target.user.username})`, inline: true },
        { name: 'Last day', value: pending.lastDay, inline: true },
        { name: 'Reason', value: REASON_LABEL[pending.reason], inline: true },
      )
      .setDescription(`${FINAL_PAY[pending.reason]}\nConfirm the details with your accountant.`)
      .setTimestamp()],
  });
  await audit(ctx, {
    title: 'Offboarded', color: COLORS.coral, user: target.user,
    fields: [
      { name: 'Member', value: `${target.displayName} (<@${target.id}>)` },
      { name: 'Reason', value: `${REASON_LABEL[pending.reason]} · last day ${pending.lastDay}` },
      { name: 'By', value: `<@${interaction.user.id}>` },
      { name: 'Roles removed', value: roles, inline: false },
    ],
  });
  return interaction.update({ content: `Done. ${target.displayName} was removed and Finance was notified.`, components: [] });
}

export default {
  name: 'onboarding',
  commands,

  async init(ctx) {
    const invites = await ctx.guild.invites.fetch().catch(() => null);
    if (invites) inviteCache = new Map(invites.map(cacheEntry));
    ctx.client.on(Events.GuildMemberAdd, (m) => onJoin(m, ctx).catch((e) => botLog(ctx, `⚠️ join handler: ${e.message}`)));
    ctx.client.on(Events.InviteCreate, (inv) => inviteCache.set(...cacheEntry(inv)));
    // Keep deleted invites briefly: a single-use invite is deleted the moment it's used,
    // sometimes before the join event arrives.
    ctx.client.on(Events.InviteDelete, (inv) => setTimeout(() => inviteCache.delete(inv.code), 15_000));
  },

  async command(interaction, ctx) {
    if (interaction.commandName === 'invite') return createInvite(interaction, ctx);
    if (interaction.commandName === 'offboard') return offboardPrompt(interaction, ctx);
  },

  async component(interaction, ctx, action, args) {
    switch (action) {
      case 'start': return start(interaction, ctx);
      case 'agree': return interaction.showModal(onboardingModal(ctx, interaction.user.id));
      case 'form': return submitForm(interaction, ctx, args[0]);
      case 'approve': return approve(interaction, ctx, Number(args[0]), args[1] === 'contractor' ? 'contractor' : 'employee');
      case 'deny': return denyPrompt(interaction, ctx, Number(args[0]));
      case 'denyform': return deny(interaction, ctx, Number(args[0]));
      case 'offboard': return offboard(interaction, ctx, args[0]);
      case 'cancel': return interaction.update({ content: 'Cancelled.', components: [] });
      default: return undefined;
    }
  },
};
