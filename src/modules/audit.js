import { AutoModerationActionType, Events } from 'discord.js';
import { audit, COLORS } from '../lib/log.js';

// Departures, role and nickname changes, and AutoMod blocks go to #audit-log.
// (Joins, invites, onboarding and offboarding are logged by their own modules.)
export default {
  name: 'audit',
  commands: [],

  async init(ctx) {
    const { client, guild } = ctx;
    const ours = (g) => g.id === guild.id;

    client.on(Events.GuildMemberRemove, (member) => {
      if (!ours(member.guild) || member.user.bot) return;
      audit(ctx, {
        title: 'Member left or was removed', color: COLORS.slate, user: member.user,
        fields: [
          { name: 'Member', value: `${member.displayName ?? member.user.username} (<@${member.id}>)` },
          { name: 'Roles', value: member.roles?.cache.filter((r) => r.id !== guild.id).map((r) => r.name).join(', ') || '—' },
        ],
      });
    });

    client.on(Events.GuildMemberUpdate, (before, after) => {
      if (!ours(after.guild) || before.partial) return;
      const added = after.roles.cache.filter((r) => !before.roles.cache.has(r.id));
      const removed = before.roles.cache.filter((r) => !after.roles.cache.has(r.id));
      if (added.size || removed.size) {
        audit(ctx, {
          title: 'Roles changed', color: COLORS.blue, user: after.user,
          fields: [
            { name: 'Member', value: `<@${after.id}>` },
            ...(added.size ? [{ name: 'Added', value: added.map((r) => r.name).join(', ') }] : []),
            ...(removed.size ? [{ name: 'Removed', value: removed.map((r) => r.name).join(', ') }] : []),
          ],
        });
      }
      if (before.nickname !== after.nickname) {
        audit(ctx, {
          title: 'Nickname changed', color: COLORS.slate, user: after.user,
          fields: [
            { name: 'Member', value: `<@${after.id}>` },
            { name: 'From', value: before.nickname ?? '—' },
            { name: 'To', value: after.nickname ?? '—' },
          ],
        });
      }
    });

    // One execution event fires per action; log the block, and never the matched text.
    client.on(Events.AutoModerationActionExecution, (execution) => {
      if (!ours(execution.guild) || execution.action.type !== AutoModerationActionType.BlockMessage) return;
      audit(ctx, {
        title: 'AutoMod blocked a message', color: COLORS.coral, user: execution.user ?? undefined,
        fields: [
          { name: 'Member', value: `<@${execution.userId}>` },
          { name: 'Channel', value: execution.channelId ? `<#${execution.channelId}>` : '—' },
          { name: 'Rule', value: execution.autoModerationRule?.name ?? execution.ruleId },
        ],
        description: 'Content redacted: it matched a sensitive-data pattern (SSN or card number).',
      });
    });
  },
};
