import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  LabelBuilder, MessageFlags, ModalBuilder, SlashCommandBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle, ThreadAutoArchiveDuration,
} from 'discord.js';
import * as cc from '../../config/contracts.config.js';
import {
  ContractInputError, buildContracts, contractChoices, contractNo, countersignProblem, namesMatch,
  pct, poolAllocated, sha256,
} from '../lib/contracts.js';
import { renderContractPdf } from '../lib/contract-pdf.js';
import { audit, botLog, COLORS, ts } from '../lib/log.js';
import { containsSensitive, SENSITIVE_WARNING } from '../lib/safety.js';
import { todayIn } from '../lib/schedule.js';

// Agreements are sent with /contract send, signed in a private thread (the person first, then a
// managing member for the Company), and filed: the executed PDF is stored in the database,
// posted to the archive channel, and DMed to the signer. Founder agreements use a leadership-only
// channel. Signing your founder agreement links your Discord account to your officer role,
// which is what lets you sign for the Company.

const ephemeral = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });

const MEMBER_CONSENT = 'I have read this agreement, I agree to sign it electronically, and I intend my typed name to be my signature.';
const companyConsent = (officer) => `I sign for ${cc.company.legalName} as its ${officer.title}, I am authorized to do so, and I intend my typed name to be my signature.`;

const STATUS = {
  sent: { label: 'Waiting for signature', color: COLORS.amber },
  signed: { label: 'Signed; waiting for the Company', color: COLORS.blue },
  executed: { label: 'Fully executed', color: COLORS.green },
  void: { label: 'Void', color: COLORS.slate },
};

const commands = [
  new SlashCommandBuilder()
    .setName('contract').setDescription('Send, sign and look up AYC agreements')
    .addSubcommand((s) => s
      .setName('send').setDescription('Send an agreement for signature (HR and managing members)')
      .addUserOption((o) => o.setName('member').setDescription('Who signs it').setRequired(true))
      .addStringOption((o) => o.setName('contract').setDescription('Which agreement').setRequired(true).addChoices(...contractChoices()))
      .addStringOption((o) => o.setName('legal_name').setDescription('Their full legal name (founders: not needed)').setMaxLength(100))
      .addStringOption((o) => o.setName('start_date').setDescription('YYYY-MM-DD (default: today)').setMinLength(10).setMaxLength(10))
      .addNumberOption((o) => o.setName('equity_percent').setDescription('Leads and Staff: equity from the 8% pool, e.g. 4 for 4%').setMinValue(0.0001).setMaxValue(8))
      .addIntegerOption((o) => o.setName('vesting_months').setDescription('Equity vesting period (default 48; 0 = fully vested now)').setMinValue(0).setMaxValue(120))
      .addIntegerOption((o) => o.setName('cliff_months').setDescription('Months before any equity vests (default 12)').setMinValue(0).setMaxValue(119))
      .addStringOption((o) => o.setName('title').setDescription('Equity grant only: their job title').setMaxLength(80))
      .addStringOption((o) => o.setName('end_date').setDescription('Interns: last day, YYYY-MM-DD (default: 12 weeks)').setMinLength(10).setMaxLength(10))
      .addIntegerOption((o) => o.setName('hours_per_week').setDescription('Expected hours per week (default 20; interns 15)').setMinValue(1).setMaxValue(40))
      .addStringOption((o) => o.setName('mentor').setDescription("Interns: mentor's name (default: the department Lead)").setMaxLength(80))
      .addStringOption((o) => o.setName('school').setDescription('Interns: school or program, if any').setMaxLength(100))
      .addStringOption((o) => o.setName('location').setDescription('Work location (default: remote, within California)').setMaxLength(100))
      .addStringOption((o) => o.setName('prior_inventions').setDescription('Their own prior work to exclude from the IP assignment (default: None)').setMaxLength(500))
      .addNumberOption((o) => o.setName('threshold').setDescription('Equity: distribution threshold in USD (default 0)').setMinValue(0)))
    .addSubcommand((s) => s.setName('mine').setDescription('Get copies of the agreements you have signed'))
    .addSubcommand((s) => s
      .setName('list').setDescription('Agreements and their status (HR and managing members)')
      .addUserOption((o) => o.setName('member').setDescription('Only this person')))
    .addSubcommand((s) => s.setName('pool').setDescription('How much of the 8% employee equity pool is allocated')),
].map((c) => c.toJSON());

// ── Lookups ────────────────────────────────────────────────────────────────
const getContract = (ctx, id) => ctx.db.prepare('SELECT * FROM contracts WHERE id = ?').get(id);
const officerOf = (ctx, userId) => {
  const row = ctx.db.prepare('SELECT officer FROM officer_accounts WHERE user_id = ?').get(userId);
  return row ? cc.officers.find((o) => o.key === row.officer) : undefined;
};
const linkedOfficers = (ctx) => ctx.db.prepare('SELECT officer, user_id FROM officer_accounts').all()
  .map((r) => ({ ...cc.officers.find((o) => o.key === r.officer), userId: r.user_id }))
  .filter((o) => o.key);
const isOwner = (ctx, userId) => userId === ctx.guild.ownerId;
// HR prepares and sends agreements; managing members also sign for the Company.
const canManage = (ctx, member) => isOwner(ctx, member.id) || Boolean(officerOf(ctx, member.id)) || ctx.hasRole(member, 'hr');
const json = (s) => (s ? JSON.parse(s) : null);
const threadUrl = (ctx, c) => (c.thread_id ? `https://discord.com/channels/${ctx.guild.id}/${c.thread_id}` : '');

function fileName(c, executed) {
  const base = `${contractNo(c.id)} ${c.title.split(':').pop().trim()} ${c.legal_name}${executed ? ' signed' : ''}`;
  return `${base.replace(/[^A-Za-z0-9 ._-]+/g, '').trim().replace(/\s+/g, '_')}.pdf`;
}

function pdfFor(ctx, c) {
  const fields = json(c.fields);
  return renderContractPdf({
    number: contractNo(c.id), title: c.title, body: c.body, sha256: c.sha256, version: c.version,
    kind: c.kind, legalName: c.legal_name, issuedAt: c.sent_at, issuedBy: fields.sentByName,
    memberSignature: json(c.member_signature), companySignature: json(c.company_signature),
  }, { timezone: ctx.config.timezone });
}

function terms(c) {
  const f = json(c.fields);
  const out = [];
  if (c.kind === 'founder') {
    const o = cc.officers.find((x) => x.key === f.officer);
    out.push({ name: 'Role', value: o.titles }, { name: 'Interest', value: `${pct(o.interest)}% (Operating Agreement)` });
  }
  if (c.kind === 'team' || c.kind === 'intern') out.push({ name: 'Start date', value: f.startDate });
  if (c.kind === 'intern') out.push({ name: 'End date', value: f.endDate }, { name: 'Hours / week', value: `up to ${f.hoursPerWeek}` });
  if (c.kind === 'equity') {
    out.push(
      { name: 'Equity', value: `${pct(c.equity_percent)}% from the 8% pool` },
      { name: 'Vesting', value: f.vestingMonths ? `${f.vestingMonths} months${f.cliffMonths ? `, ${f.cliffMonths}-month cliff` : ''}, from ${f.startDate}` : 'Fully vested at signing' },
    );
  }
  return out;
}

function embedFor(c) {
  const s = STATUS[c.status];
  const ms = json(c.member_signature);
  const cs = json(c.company_signature);
  const fields = [
    { name: 'Contract', value: contractNo(c.id), inline: true },
    { name: c.kind === 'equity' ? 'Recipient' : 'Signer', value: `${c.legal_name} (<@${c.member_id}>)`, inline: true },
    { name: 'Status', value: s.label, inline: true },
    ...terms(c).map((t) => ({ ...t, inline: true })),
  ];
  if (ms) fields.push({ name: 'Signed', value: `${ms.name} ${ts(ms.at)}`, inline: false });
  if (cs) fields.push({ name: 'Signed for the Company', value: `${cs.name}, ${cs.title} ${ts(cs.at)}`, inline: false });
  if (c.status === 'void') fields.push({ name: 'Voided', value: `By <@${c.voided_by}>: ${c.void_reason}`.slice(0, 1024), inline: false });
  return new EmbedBuilder()
    .setTitle(`📝 ${c.title}`.slice(0, 256)).setColor(s.color).addFields(fields)
    .setFooter({ text: `Template v${c.version} · SHA-256 ${c.sha256.slice(0, 16)}…` });
}

function buttonsFor(c) {
  const voidBtn = new ButtonBuilder().setCustomId(`contracts:void:${c.id}`).setLabel('Void').setStyle(ButtonStyle.Secondary);
  if (c.status === 'sent') {
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`contracts:sign:${c.id}`).setLabel('Review & sign').setEmoji('✍️').setStyle(ButtonStyle.Primary),
      voidBtn,
    )];
  }
  if (c.status === 'signed') {
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`contracts:countersign:${c.id}`).setLabel('Sign for the Company').setEmoji('🖊️').setStyle(ButtonStyle.Success),
      voidBtn,
    )];
  }
  return [];
}

// Threads auto-archive after a week; reopen before editing or posting.
async function openThread(ctx, threadId) {
  const thread = await ctx.guild.channels.fetch(threadId).catch(() => null);
  if (thread?.archived && !thread.locked) await thread.setArchived(false).catch(() => {});
  return thread;
}

async function refreshMessage(ctx, id) {
  const c = getContract(ctx, id);
  if (!c?.thread_id || !c.message_id) return;
  const thread = await openThread(ctx, c.thread_id);
  const msg = await thread?.messages.fetch(c.message_id).catch(() => null);
  await msg?.edit({ embeds: [embedFor(c)], components: buttonsFor(c), allowedMentions: { parse: [] } }).catch(() => {});
}

// ── /contract send ─────────────────────────────────────────────────────────
function readOptions(interaction, ctx) {
  const o = interaction.options;
  return {
    choice: o.getString('contract'),
    today: todayIn(ctx.config.timezone),
    legalName: o.getString('legal_name'),
    startDate: o.getString('start_date'),
    equityPercent: o.getNumber('equity_percent'),
    vestingMonths: o.getInteger('vesting_months'),
    cliffMonths: o.getInteger('cliff_months'),
    relatedTitle: o.getString('title'),
    endDate: o.getString('end_date'),
    hoursPerWeek: o.getInteger('hours_per_week'),
    mentor: o.getString('mentor'),
    school: o.getString('school'),
    location: o.getString('location'),
    priorInventions: o.getString('prior_inventions'),
    threshold: o.getNumber('threshold'),
  };
}

async function send(interaction, ctx) {
  if (!canManage(ctx, interaction.member)) {
    return interaction.reply(ephemeral('Only HR and the managing members (CEO, CFO and COO) can send agreements.'));
  }
  const target = interaction.options.getMember('member');
  if (!target || target.user.bot) return interaction.reply(ephemeral("Choose a person who's in the server."));
  const input = readOptions(interaction, ctx);
  const founderKey = input.choice.startsWith('founder:') ? input.choice.split(':')[1] : null;
  const isRole = input.choice.startsWith('role:');
  const role = isRole ? cc.roles.find((r) => `role:${r.key}` === input.choice) : null;

  if (founderKey && !(isOwner(ctx, interaction.user.id) || officerOf(ctx, interaction.user.id))) {
    return interaction.reply(ephemeral('Founder agreements are sent by the server owner or a managing member.'));
  }
  if (input.equityPercent != null && (founderKey || role?.kind === 'intern')) {
    return interaction.reply(ephemeral(founderKey
      ? 'Founder ownership is set by the Operating Agreement, so leave equity_percent out.'
      : 'The internship agreement is unpaid and has no equity, so leave equity_percent out.'));
  }
  const texts = [input.legalName, input.relatedTitle, input.mentor, input.school, input.location, input.priorInventions];
  if (texts.some((t) => t && containsSensitive(t))) return interaction.reply(ephemeral(SENSITIVE_WARNING));

  // The signer has to be able to see the channel their private thread opens in.
  const seesChannel = isOwner(ctx, target.id) || (founderKey ? ctx.hasRole(target, 'leadership') : ctx.hasRole(target, 'employee'));
  if (!seesChannel) {
    return interaction.reply(ephemeral(founderKey
      ? `Approve <@${target.id}>'s onboarding into Leadership first, so they can see #${cc.channels.founders}.`
      : `Approve <@${target.id}>'s onboarding first, so they can see #${cc.channels.signing}.`));
  }
  if (founderKey) {
    const linked = ctx.db.prepare('SELECT user_id FROM officer_accounts WHERE officer = ?').get(founderKey);
    if (linked && linked.user_id !== target.id) return interaction.reply(ephemeral(`That founder is already linked to <@${linked.user_id}>.`));
    const other = officerOf(ctx, target.id);
    if (other && other.key !== founderKey) return interaction.reply(ephemeral(`<@${target.id}> already signed the ${other.title} founder agreement.`));
  }

  let docs;
  try {
    docs = buildContracts({ ...input, poolAllocated: poolAllocated(ctx.db) });
  } catch (err) {
    if (err instanceof ContractInputError) return interaction.reply(ephemeral(err.message));
    throw err;
  }
  const open = docs.find((d) => d.kind !== 'equity'
    && ctx.db.prepare("SELECT 1 FROM contracts WHERE member_id = ? AND template = ? AND status IN ('sent', 'signed')").get(target.id, d.templateKey));
  if (open) return interaction.reply(ephemeral(`<@${target.id}> already has this agreement waiting. Void it first to send a new one (\`/contract list\`).`));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const now = new Date().toISOString();
  const insert = ctx.db.prepare(`
    INSERT INTO contracts (kind, template, version, title, member_id, legal_name, fields, body, sha256, equity_percent, parent_id, sent_by, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const store = ctx.db.transaction(() => {
    const extra = docs.reduce((sum, d) => sum + (d.equityPercent ?? 0), 0);
    if (poolAllocated(ctx.db) + extra > cc.company.equityPoolPercent + 1e-9) return null;
    let parent = null;
    return docs.map((d) => {
      const fields = JSON.stringify({ ...d.fields, sentByName: interaction.user.username });
      const { lastInsertRowid } = insert.run(
        d.kind, d.templateKey, d.version, d.title, target.id, d.legalName, fields, d.body, d.sha256,
        d.equityPercent, d.kind === 'equity' ? parent : null, interaction.user.id, now,
      );
      if (d.kind !== 'equity') parent = Number(lastInsertRowid);
      return Number(lastInsertRowid);
    });
  });
  const ids = store();
  if (!ids) return interaction.editReply('Another equity grant was sent at the same moment and the pool no longer has room. Check `/contract pool` and try again.');

  let thread;
  try {
    const channel = await ctx.channel(founderKey ? cc.channels.founders : cc.channels.signing);
    const name = `${docs[0].title.split(':').pop().trim()} · ${docs[0].legalName}`;
    thread = await channel.threads.create({
      name: name.slice(0, 100), type: ChannelType.PrivateThread, invitable: false,
      autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek, reason: `Agreement for ${target.user.username}`,
    });
    const people = new Set([target.id, interaction.user.id, ...linkedOfficers(ctx).map((o) => o.userId)]);
    for (const id of people) await thread.members.add(id).catch(() => {});

    const equity = docs.some((d) => d.kind === 'equity');
    await thread.send({
      content: [
        `<@${target.id}>, ${docs.length > 1 ? `here are your ${docs.length} agreements` : 'here is your agreement'} with ${cc.company.legalName}.`,
        '1. Open the PDF and read it in full. Ask any questions here before you sign.',
        `2. Press **Review & sign**${docs.length > 1 ? ' on each one' : ''}, type your full legal name, and confirm.`,
        '3. A managing member then signs for the Company. You get the signed copy by DM, and anytime with `/contract mine`.',
        equity ? '\nThe equity grant makes you a Member of the LLC. Ask for a copy of the Operating Agreement (shared by secure link) and consider talking to a tax advisor before signing: an optional 83(b) election is due within 30 days of signing.' : '',
      ].filter(Boolean).join('\n'),
      allowedMentions: { users: [target.id] },
    });
    for (const id of ids) {
      const c = getContract(ctx, id);
      const pdf = await pdfFor(ctx, c);
      const msg = await thread.send({
        embeds: [embedFor(c)], components: buttonsFor(c),
        files: [new AttachmentBuilder(pdf, { name: fileName(c, false) })], allowedMentions: { parse: [] },
      });
      ctx.db.prepare('UPDATE contracts SET thread_id = ?, message_id = ? WHERE id = ?').run(thread.id, msg.id, id);
    }
  } catch (err) {
    // Nothing reached the signer, so don't leave half-sent contracts holding equity.
    const del = ctx.db.prepare("DELETE FROM contracts WHERE id = ? AND status = 'sent'");
    for (const id of ids) del.run(id);
    await thread?.delete().catch(() => {});
    throw err;
  }

  await audit(ctx, {
    title: 'Agreement sent', color: COLORS.amber, user: interaction.user,
    fields: [
      { name: 'To', value: `${docs[0].legalName} (<@${target.id}>)` },
      { name: 'Agreements', value: ids.map((id, i) => `${contractNo(id)} ${docs[i].title}`).join('\n'), inline: false },
      { name: 'By', value: `<@${interaction.user.id}>` },
    ],
  });
  return interaction.editReply(`Sent ${ids.map(contractNo).join(' and ')} to <@${target.id}>: ${thread.url}`);
}

// ── Signing ────────────────────────────────────────────────────────────────
function signModal(c, officer) {
  const company = Boolean(officer);
  const expected = company ? officer.name : c.legal_name;
  const consent = new StringSelectMenuBuilder().setCustomId('consent').setPlaceholder('Choose to confirm').addOptions({
    label: (company ? `I sign for ${cc.company.shortName} as ${officer.title} and am authorized to` : "I've read it, agree to sign electronically, and my typed name is my signature").slice(0, 100),
    value: 'agree',
  });
  return new ModalBuilder()
    .setCustomId(`contracts:${company ? 'countersignform' : 'signform'}:${c.id}`)
    .setTitle(`Sign ${contractNo(c.id)}${company ? ' for the Company' : ''}`)
    .addLabelComponents(
      new LabelBuilder().setLabel('Type your full legal name to sign').setDescription(`Must match: ${expected}`.slice(0, 100))
        .setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)),
      new LabelBuilder().setLabel('Confirm').setStringSelectMenuComponent(consent),
    );
}

async function signPrompt(interaction, ctx, id) {
  const c = getContract(ctx, id);
  if (!c) return interaction.reply(ephemeral('That agreement no longer exists.'));
  if (interaction.user.id !== c.member_id) return interaction.reply(ephemeral(`Only <@${c.member_id}> can sign this agreement.`));
  if (c.status !== 'sent') return interaction.reply(ephemeral(c.status === 'void' ? 'This agreement was voided.' : "You've already signed this one."));
  return interaction.showModal(signModal(c));
}

function integrityOk(ctx, c) {
  if (sha256(c.body) === c.sha256) return true;
  botLog(ctx, `⚠️ ${contractNo(c.id)} failed its integrity check (stored text no longer matches its fingerprint). Signing was blocked.`);
  return false;
}

async function submitSign(interaction, ctx, id) {
  const c = getContract(ctx, id);
  if (!c || c.status !== 'sent' || interaction.user.id !== c.member_id) return interaction.reply(ephemeral('This agreement can no longer be signed.'));
  const typed = interaction.fields.getTextInputValue('name').trim().replace(/\s+/g, ' ');
  if (!namesMatch(typed, c.legal_name)) {
    return interaction.reply(ephemeral(`That doesn't match the name on the agreement (**${c.legal_name}**). If the name on it is wrong, ask HR to void it and send a corrected one.`));
  }
  if (interaction.fields.getStringSelectValues('consent')[0] !== 'agree') return interaction.reply(ephemeral('Confirm to sign.'));
  if (!integrityOk(ctx, c)) return interaction.reply(ephemeral("This agreement failed its integrity check, so it can't be signed. The admins were notified."));

  const signature = { name: typed, userId: interaction.user.id, username: interaction.user.username, at: new Date().toISOString(), consent: MEMBER_CONSENT };
  const founderKey = c.kind === 'founder' ? json(c.fields).officer : null;
  const signed = ctx.db.transaction(() => {
    const r = ctx.db.prepare("UPDATE contracts SET status = 'signed', member_signature = ? WHERE id = ? AND status = 'sent'").run(JSON.stringify(signature), id);
    if (r.changes !== 1) return false;
    if (founderKey) {
      ctx.db.prepare(`INSERT INTO officer_accounts (officer, user_id, contract_id) VALUES (?, ?, ?)
        ON CONFLICT(officer) DO UPDATE SET user_id = excluded.user_id, contract_id = excluded.contract_id, linked_at = datetime('now')`)
        .run(founderKey, c.member_id, id);
    }
    return true;
  })();
  if (!signed) return interaction.reply(ephemeral('This agreement was already signed.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await refreshMessage(ctx, id);

  const fresh = getContract(ctx, id);
  const eligible = linkedOfficers(ctx).filter((o) => !countersignProblem(fresh, o, o.userId));
  const thread = await openThread(ctx, c.thread_id);
  const who = eligible.length
    ? `${eligible.map((o) => `<@${o.userId}>`).join(' ')}: please review it and press **Sign for the Company**.`
    : (c.kind === 'equity'
      ? 'The CEO signs equity grants for the Company, once they have signed their own founder agreement here.'
      : 'A managing member signs for the Company once they have signed their own founder agreement here.');
  await thread?.send({
    content: `✍️ <@${c.member_id}> signed **${contractNo(id)}**. ${who}${founderKey ? `\n🔗 <@${c.member_id}> is now linked as the ${cc.officers.find((o) => o.key === founderKey).title} and can sign for the Company.` : ''}`,
    allowedMentions: { users: eligible.map((o) => o.userId) },
  });
  await audit(ctx, {
    title: 'Agreement signed', color: COLORS.blue, user: interaction.user,
    fields: [{ name: 'Contract', value: `${contractNo(id)} ${c.title}`, inline: false }, { name: 'Signed as', value: typed }],
  });
  return interaction.editReply(`Signed. A managing member will countersign, and you'll get the final copy by DM.${founderKey ? ' You can now sign for the Company on other agreements.' : ''}`);
}

async function countersignPrompt(interaction, ctx, id) {
  const c = getContract(ctx, id);
  if (!c || c.status !== 'signed') return interaction.reply(ephemeral('This agreement is not waiting for a Company signature.'));
  const officer = officerOf(ctx, interaction.user.id);
  const problem = countersignProblem(c, officer, interaction.user.id);
  if (problem) return interaction.reply(ephemeral(problem));
  return interaction.showModal(signModal(c, officer));
}

async function submitCountersign(interaction, ctx, id) {
  const c = getContract(ctx, id);
  const officer = officerOf(ctx, interaction.user.id);
  if (!c || c.status !== 'signed') return interaction.reply(ephemeral('This agreement is not waiting for a Company signature.'));
  const problem = countersignProblem(c, officer, interaction.user.id);
  if (problem) return interaction.reply(ephemeral(problem));
  const typed = interaction.fields.getTextInputValue('name').trim().replace(/\s+/g, ' ');
  if (!namesMatch(typed, officer.name)) return interaction.reply(ephemeral(`That doesn't match your name as ${officer.title} (**${officer.name}**).`));
  if (interaction.fields.getStringSelectValues('consent')[0] !== 'agree') return interaction.reply(ephemeral('Confirm to sign.'));
  if (!integrityOk(ctx, c)) return interaction.reply(ephemeral("This agreement failed its integrity check, so it can't be signed. The admins were notified."));

  const signature = {
    name: typed, title: officer.title, officer: officer.key, userId: interaction.user.id,
    username: interaction.user.username, at: new Date().toISOString(), consent: companyConsent(officer),
  };
  const r = ctx.db.prepare("UPDATE contracts SET status = 'executed', company_signature = ?, executed_at = ? WHERE id = ? AND status = 'signed'")
    .run(JSON.stringify(signature), signature.at, id);
  if (r.changes !== 1) return interaction.reply(ephemeral('Someone already signed this for the Company.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await finalize(ctx, id, interaction.user);
  return interaction.editReply(`Signed for the Company. ${contractNo(id)} is fully executed and filed.`);
}

// Store, file and deliver an executed agreement.
async function finalize(ctx, id, countersigner) {
  const c = getContract(ctx, id);
  const pdf = await pdfFor(ctx, c);
  ctx.db.prepare('UPDATE contracts SET pdf = ? WHERE id = ?').run(pdf, id);
  const file = () => new AttachmentBuilder(pdf, { name: fileName(c, true) });
  await refreshMessage(ctx, id);

  const archive = await ctx.channel(c.kind === 'founder' ? cc.channels.founders : cc.channels.archive);
  const filed = await archive.send({
    content: `📁 **${contractNo(id)}** fully executed: ${c.legal_name}`,
    embeds: [embedFor(c)], files: [file()], allowedMentions: { parse: [] },
  });
  ctx.db.prepare('UPDATE contracts SET archive_message_id = ? WHERE id = ?').run(filed.id, id);

  const member = await ctx.guild.members.fetch(c.member_id).catch(() => null);
  const dmOk = member
    ? await member.send({
      content: `Your signed **${c.title}** with ${cc.company.legalName} (${contractNo(id)}). Keep this copy for your records; you can get it again anytime with \`/contract mine\`.`,
      files: [file()],
    }).then(() => true, () => false)
    : false;

  const thread = await openThread(ctx, c.thread_id);
  await thread?.send({
    content: `✅ **${contractNo(id)}** is fully executed. The signed copy is attached${dmOk ? ' and was sent to you by DM' : ' (DMs are closed, so use `/contract mine` for a copy)'}.`,
    files: [file()], allowedMentions: { parse: [] },
  });
  // Close the thread once nothing in it is waiting for a signature.
  const waiting = ctx.db.prepare("SELECT COUNT(*) AS n FROM contracts WHERE thread_id = ? AND status IN ('sent', 'signed')").get(c.thread_id).n;
  if (thread && !waiting) {
    await thread.setLocked(true).catch(() => {});
    await thread.setArchived(true).catch(() => {});
  }
  const pool = c.kind === 'equity' ? [{ name: 'Pool', value: `${pct(poolAllocated(ctx.db))}% of ${pct(cc.company.equityPoolPercent)}% allocated` }] : [];
  await audit(ctx, {
    title: 'Agreement executed', color: COLORS.green, user: countersigner,
    fields: [
      { name: 'Contract', value: `${contractNo(id)} ${c.title}`, inline: false },
      { name: 'Signer', value: `${c.legal_name} (<@${c.member_id}>)` },
      { name: 'For the Company', value: `<@${countersigner.id}>` },
      ...pool,
      { name: 'Filed', value: filed.url },
    ],
  });
}

// ── Voiding ────────────────────────────────────────────────────────────────
async function voidPrompt(interaction, ctx, id) {
  const c = getContract(ctx, id);
  if (!c) return interaction.reply(ephemeral('That agreement no longer exists.'));
  if (!(canManage(ctx, interaction.member) || interaction.user.id === c.sent_by)) {
    return interaction.reply(ephemeral('Only HR and the managing members can void agreements.'));
  }
  if (c.status === 'executed') return interaction.reply(ephemeral("Executed agreements can't be voided here. End or change them with a new signed agreement."));
  if (c.status === 'void') return interaction.reply(ephemeral('Already void.'));
  return interaction.showModal(new ModalBuilder().setCustomId(`contracts:voidform:${id}`).setTitle(`Void ${contractNo(id)}`).addLabelComponents(
    new LabelBuilder().setLabel('Why?').setDescription('Shown in the thread and the audit log.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(true)),
  ));
}

async function submitVoid(interaction, ctx, id) {
  const c = getContract(ctx, id);
  if (!c || !['sent', 'signed'].includes(c.status)) return interaction.reply(ephemeral('This agreement can no longer be voided.'));
  if (!(canManage(ctx, interaction.member) || interaction.user.id === c.sent_by)) return interaction.reply(ephemeral('Only HR and the managing members can void agreements.'));
  const reason = interaction.fields.getTextInputValue('reason').trim();
  // A team agreement and its equity grant stand or fall together.
  const pairId = c.parent_id ?? ctx.db.prepare('SELECT id FROM contracts WHERE parent_id = ?').get(id)?.id;
  const voided = ctx.db.transaction(() => [id, pairId].filter(Boolean).filter((cid) => {
    const r = ctx.db.prepare("UPDATE contracts SET status = 'void', void_reason = ?, voided_by = ? WHERE id = ? AND status IN ('sent', 'signed')")
      .run(reason, interaction.user.id, cid);
    if (r.changes) ctx.db.prepare('DELETE FROM officer_accounts WHERE contract_id = ?').run(cid);
    return r.changes === 1;
  }))();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  for (const cid of voided) await refreshMessage(ctx, cid);
  const thread = await openThread(ctx, c.thread_id);
  await thread?.send({ content: `🚫 ${voided.map(contractNo).join(' and ')} voided by <@${interaction.user.id}>: ${reason}`, allowedMentions: { parse: [] } });
  await audit(ctx, {
    title: 'Agreement voided', color: COLORS.slate, user: interaction.user,
    fields: [{ name: 'Contracts', value: voided.map(contractNo).join(', ') }, { name: 'Reason', value: reason, inline: false }],
  });
  return interaction.editReply(`Voided ${voided.map(contractNo).join(' and ')}.`);
}

// ── Lookups for people ─────────────────────────────────────────────────────
async function mine(interaction, ctx) {
  const rows = ctx.db.prepare('SELECT * FROM contracts WHERE member_id = ? ORDER BY id').all(interaction.user.id);
  const executed = rows.filter((c) => c.status === 'executed' && c.pdf);
  const waiting = rows.filter((c) => c.status === 'sent' || c.status === 'signed');
  const lines = [
    executed.length ? `Your signed agreements (${executed.length}) are attached.` : "You don't have any fully signed agreements yet.",
    ...waiting.map((c) => `• ${contractNo(c.id)} ${c.title}: ${STATUS[c.status].label.toLowerCase()} ${threadUrl(ctx, c)}`),
  ];
  return interaction.reply(ephemeral(lines.join('\n'), {
    files: executed.slice(-10).map((c) => new AttachmentBuilder(c.pdf, { name: fileName(c, true) })),
  }));
}

async function list(interaction, ctx) {
  if (!canManage(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR and the managing members can list agreements.'));
  const who = interaction.options.getUser('member');
  // Founder agreements live in a leadership-only channel, so only managing members see them listed.
  const seeFounders = isOwner(ctx, interaction.user.id) || Boolean(officerOf(ctx, interaction.user.id));
  const rows = ctx.db.prepare(`SELECT id, kind, title, legal_name, member_id, status, thread_id FROM contracts
    WHERE (? IS NULL OR member_id = ?) ORDER BY id DESC LIMIT 40`).all(who?.id ?? null, who?.id ?? null)
    .filter((c) => seeFounders || c.kind !== 'founder').slice(0, 25);
  if (!rows.length) return interaction.reply(ephemeral('No agreements yet. Send one with `/contract send`.'));
  const lines = rows.map((c) => `**${contractNo(c.id)}** ${c.title.split(':').pop().trim()} · ${c.legal_name} · ${STATUS[c.status].label}${c.thread_id ? ` · ${threadUrl(ctx, c)}` : ''}`);
  return interaction.reply(ephemeral(lines.join('\n').slice(0, 1990)));
}

async function pool(interaction, ctx) {
  if (!canManage(ctx, interaction.member)) return interaction.reply(ephemeral('Only HR and the managing members can see the equity pool.'));
  const grants = ctx.db.prepare("SELECT id, legal_name, equity_percent, status FROM contracts WHERE kind = 'equity' AND status != 'void' ORDER BY id").all();
  const executed = grants.filter((g) => g.status === 'executed').reduce((s, g) => s + g.equity_percent, 0);
  const allocated = poolAllocated(ctx.db);
  const total = cc.company.equityPoolPercent;
  const lines = [
    `**Employee equity pool: ${pct(total)}%** (Operating Agreement §2.4)`,
    `Granted: ${pct(executed)}% · Waiting for signatures: ${pct(allocated - executed)}% · Unallocated: **${pct(total - allocated)}%**`,
    ...grants.map((g) => `• ${contractNo(g.id)} ${g.legal_name}: ${pct(g.equity_percent)}% (${STATUS[g.status].label.toLowerCase()})`),
  ];
  return interaction.reply(ephemeral(lines.join('\n').slice(0, 1990)));
}

export default {
  name: 'contracts',
  commands,
  async command(interaction, ctx) {
    if (interaction.commandName !== 'contract') return undefined;
    switch (interaction.options.getSubcommand()) {
      case 'send': return send(interaction, ctx);
      case 'mine': return mine(interaction, ctx);
      case 'list': return list(interaction, ctx);
      case 'pool': return pool(interaction, ctx);
      default: return undefined;
    }
  },
  async component(interaction, ctx, action, args) {
    const id = Number(args[0]);
    switch (action) {
      case 'sign': return signPrompt(interaction, ctx, id);
      case 'signform': return submitSign(interaction, ctx, id);
      case 'countersign': return countersignPrompt(interaction, ctx, id);
      case 'countersignform': return submitCountersign(interaction, ctx, id);
      case 'void': return voidPrompt(interaction, ctx, id);
      case 'voidform': return submitVoid(interaction, ctx, id);
      default: return undefined;
    }
  },
};
