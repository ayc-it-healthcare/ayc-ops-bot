import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { audit, COLORS } from '../lib/log.js';

// Intern liaisons: in each department's liaison pair, one person faces each of the other two
// departments. The Liaison role opens the 🤝 LIAISONS category. HR and Leadership hand it out
// here because neither role can manage roles directly.

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const memberOption = (o) => o.setName('member').setDescription('Who').setRequired(true);

const commands = [
  new SlashCommandBuilder().setName('liaison').setDescription('Department liaisons (HR, Leadership)')
    .addSubcommand((s) => s.setName('add').setDescription('Give someone the Liaison role').addUserOption(memberOption))
    .addSubcommand((s) => s.setName('remove').setDescription('Take the Liaison role away').addUserOption(memberOption))
    .addSubcommand((s) => s.setName('list').setDescription('Current liaisons and their departments')),
].map((c) => c.toJSON());

const departmentsOf = (ctx, member) => ctx.layout.departments
  .filter((d) => d.roleKey !== 'leadership' && ctx.hasRole(member, d.roleKey))
  .map((d) => d.label);

async function list(interaction, ctx) {
  const roleId = ctx.ids.role('liaison');
  const members = (await ctx.guild.members.fetch()).filter((m) => m.roles.cache.has(roleId));
  if (!members.size) return interaction.reply(ephemeral('No liaisons yet. Add one with `/liaison add`.'));
  const lines = members.map((m) => `• <@${m.id}> · ${departmentsOf(ctx, m).join(', ') || 'no department role'}`);
  return interaction.reply(ephemeral(`**Liaisons (${members.size})**\n${lines.join('\n')}`.slice(0, 1990)));
}

async function change(interaction, ctx, adding) {
  const target = interaction.options.getMember('member');
  const roleId = ctx.ids.role('liaison');
  if (!roleId) return interaction.reply(ephemeral('The Liaison role is missing. Run `npm run setup`.'));
  if (!target || target.user.bot) return interaction.reply(ephemeral("Choose a person who's in the server."));
  const has = target.roles.cache.has(roleId);
  if (adding) {
    if (has) return interaction.reply(ephemeral(`<@${target.id}> is already a liaison.`));
    if (!ctx.hasRole(target, ...ctx.config.liaison.eligibleRoles)) {
      return interaction.reply(ephemeral(`Approve <@${target.id}>'s onboarding first. Liaisons must already be an Employee or Contractor.`));
    }
    await target.roles.add(roleId, `Liaison added by ${interaction.user.username}`);
  } else {
    if (!has) return interaction.reply(ephemeral(`<@${target.id}> isn't a liaison.`));
    await target.roles.remove(roleId, `Liaison removed by ${interaction.user.username}`);
  }
  await audit(ctx, {
    title: adding ? 'Liaison added' : 'Liaison removed', color: adding ? COLORS.green : COLORS.slate, user: interaction.user,
    fields: [{ name: 'Member', value: `<@${target.id}>` }, { name: 'Department', value: departmentsOf(ctx, target).join(', ') || '—' }, { name: 'By', value: `<@${interaction.user.id}>` }],
  });
  const sync = ctx.ids.channel('liaison-sync');
  return interaction.reply(ephemeral(adding
    ? `<@${target.id}> is now a liaison and can see the liaison channels${sync ? `, starting with <#${sync}>` : ''}.`
    : `<@${target.id}> is no longer a liaison.`));
}

export default {
  name: 'liaison',
  commands,

  async command(interaction, ctx) {
    if (!ctx.isStaff(interaction.member, ctx.config.liaison.managerRoles)) return interaction.reply(ephemeral('Only HR and Leadership can manage liaisons.'));
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') return list(interaction, ctx);
    return change(interaction, ctx, sub === 'add');
  },
};
