import { renderContent } from '../setup/extras.js';

// Everything modules share: config, DB, and lookups from config keys to live channels/roles.
export function createContext({ client, guild, db, layout, config, map }) {
  const channelDefs = layout.categories.flatMap((c) => c.channels);
  const ids = {
    channel(key) {
      const def = channelDefs.find((c) => c.key === key);
      return map.channels[key] ?? guild.channels.cache.find((c) => c.name === def?.name)?.id;
    },
    role(key) {
      const def = layout.roles.find((r) => r.key === key);
      return map.roles[key] ?? guild.roles.cache.find((r) => r.name === def?.name)?.id;
    },
  };

  async function channel(key) {
    const id = ids.channel(key);
    if (!id) throw new Error(`Channel "${key}" not found. Run \`npm run setup\`.`);
    return guild.channels.cache.get(id) ?? guild.channels.fetch(id);
  }

  const hasRole = (member, ...keys) => keys.some((k) => {
    const id = ids.role(k);
    return id && member.roles.cache.has(id);
  });
  // Owner and Admin can always do staff actions.
  const isStaff = (member, roleKeys = []) => member.id === guild.ownerId || hasRole(member, 'admin', ...roleKeys);

  const allIds = () => ({
    channels: Object.fromEntries(channelDefs.map((c) => [c.key, ids.channel(c.key)]).filter(([, v]) => v)),
    roles: Object.fromEntries(layout.roles.map((r) => [r.key, ids.role(r.key)]).filter(([, v]) => v)),
  });
  const render = (text, vars = {}) => renderContent(
    text.replace(/\{(name|title|department|startDate)\}/g, (m, k) => vars[k] ?? m),
    allIds(),
    layout,
  );

  return { client, guild, db, layout, config, map, ids, channel, hasRole, isStaff, render };
}
