import { ChannelType, OverwriteType } from 'discord.js';

const REASON = 'AYC setup (config/server.config.js)';

// Run a plan from planLayout() against the live server. Returns the key -> id map.
export async function applyLayout(guild, desired, plan, log = console.log) {
  const ids = {
    roles: { ...plan.resolved.roles },
    categories: { ...plan.resolved.categories },
    channels: { ...plan.resolved.channels },
  };
  const me = await guild.members.fetchMe();
  const botRoleId = (me.roles.botRole ?? me.roles.highest).id;
  const personIds = Object.fromEntries((desired.people ?? []).map((p) => [`@${p.key}`, p.id]));
  const managedIds = () => new Set([guild.id, botRoleId, ...Object.values(ids.roles), ...Object.values(personIds)]);

  // Desired overwrites (by role key, or '@key' for a person) as Discord overwrites, keeping any
  // setup doesn't manage (other members, or roles not in the config).
  const overwrites = (wanted, current = []) => {
    const list = Object.entries(wanted).map(([key, { allow, deny }]) => {
      if (key.startsWith('@')) {
        if (!personIds[key]) throw new Error(`No Discord user ID for "${key}"`);
        return { id: personIds[key], type: OverwriteType.Member, allow, deny };
      }
      const id = key === 'everyone' ? guild.id : key === 'bot' ? botRoleId : ids.roles[key];
      if (!id) throw new Error(`No role ID for "${key}"`);
      return { id, type: OverwriteType.Role, allow, deny };
    });
    const managed = managedIds();
    for (const ow of current) {
      if (!managed.has(ow.id)) list.push({ id: ow.id, type: ow.type, allow: ow.allow.bitfield, deny: ow.deny.bitfield });
    }
    return list;
  };

  const desiredCategory = (key) => desired.categories.find((c) => c.key === key);
  const desiredChannel = (key) => desired.channels.find((c) => c.key === key);

  for (const a of plan.actions) {
    switch (a.kind) {
      case 'createRole': {
        const { name, color, hoist, mentionable, permissions } = a.data;
        const role = await guild.roles.create({
          name, hoist, mentionable, permissions, reason: REASON,
          ...(color ? { colors: { primaryColor: color } } : {}),
        });
        ids.roles[a.key] = role.id;
        log(`  created role ${name}`);
        break;
      }
      case 'updateRole': {
        const { color, ...rest } = a.changes;
        await guild.roles.edit(a.id, {
          ...rest, reason: REASON,
          ...(color !== undefined ? { colors: { primaryColor: color } } : {}),
        });
        log(`  updated role ${a.changes.name ?? desired.roles.find((r) => r.key === a.key).name}`);
        break;
      }
      case 'reorderRoles': {
        const order = a.order.map((k) => ids.roles[k]);
        try {
          await guild.roles.setPositions(order.map((role, i) => ({ role, position: order.length - i })));
          log('  ordered roles');
        } catch (err) {
          if (err.code !== 50013) throw err;
          // Discord can leave new roles tied at the bot's own position, and a bot can't move roles
          // above itself. Ties sort by creation time, which is config order on a first run.
          await guild.roles.fetch();
          const current = [...order].sort((x, y) => guild.roles.cache.get(y).position - guild.roles.cache.get(x).position);
          if (current.join() !== order.join()) {
            throw new Error('Discord won\'t let the bot sort its roles. In Server Settings > Roles, drag "AYC Bot" to the top of the list, then run setup again.');
          }
          log('  roles already in order');
        }
        break;
      }
      case 'updateEveryone':
        await guild.roles.everyone.setPermissions(a.permissions, REASON);
        log('  updated @everyone permissions');
        break;
      case 'createCategory': {
        const cat = await guild.channels.create({
          name: a.data.name, type: ChannelType.GuildCategory,
          permissionOverwrites: overwrites(a.data.overwrites), reason: REASON,
        });
        ids.categories[a.key] = cat.id;
        log(`  created category ${a.data.name}`);
        break;
      }
      case 'updateCategory': {
        const cat = await guild.channels.fetch(a.id);
        const want = desiredCategory(a.key);
        await cat.edit({
          ...(a.changes.name ? { name: want.name } : {}),
          ...(a.changes.overwrites ? { permissionOverwrites: overwrites(want.overwrites, [...cat.permissionOverwrites.cache.values()]) } : {}),
          reason: REASON,
        });
        log(`  updated category ${want.name}`);
        break;
      }
      case 'createChannel': {
        const ch = a.data;
        const options = {
          name: ch.name, type: ch.type, parent: ids.categories[ch.parentKey],
          permissionOverwrites: overwrites(ch.overwrites), reason: REASON,
          ...(ch.topic ? { topic: ch.topic } : {}),
        };
        let created;
        try {
          created = await guild.channels.create(options);
        } catch (err) {
          if (ch.type !== ChannelType.GuildForum) throw err;
          // Forum channels can be unavailable on some servers; fall back to a text channel.
          log(`  ! forum #${ch.name} failed (${err.message}); creating a text channel instead`);
          created = await guild.channels.create({ ...options, type: ChannelType.GuildText });
        }
        ids.channels[a.key] = created.id;
        log(`  created ${ch.kind} ${ch.name}`);
        break;
      }
      case 'updateChannel': {
        const ch = await guild.channels.fetch(a.id);
        const want = desiredChannel(a.key);
        if (a.changes.parentKey) {
          await ch.edit({ parent: ids.categories[want.parentKey], lockPermissions: false, reason: REASON });
        }
        const edit = {
          ...(a.changes.name ? { name: want.name } : {}),
          ...('topic' in a.changes ? { topic: want.topic } : {}),
          ...(a.changes.overwrites || a.changes.parentKey
            ? { permissionOverwrites: overwrites(want.overwrites, [...ch.permissionOverwrites.cache.values()]) }
            : {}),
        };
        if (Object.keys(edit).length) await ch.edit({ ...edit, reason: REASON });
        log(`  updated ${want.kind} ${want.name}`);
        break;
      }
      case 'reorderChannels': {
        await guild.channels.fetch();
        const positions = [];
        desired.categories.forEach((c, i) => positions.push({ channel: ids.categories[c.key], position: i }));
        // Categories the config doesn't know about go after ours.
        const ours = new Set(Object.values(ids.categories));
        [...guild.channels.cache.values()]
          .filter((c) => c.type === ChannelType.GuildCategory && !ours.has(c.id))
          .sort((x, y) => x.position - y.position)
          .forEach((c, i) => positions.push({ channel: c.id, position: desired.categories.length + i }));
        // Channels are already in the right category (create/update set it); Discord rejects
        // bulk position updates that include more than one parent change.
        for (const cat of desired.categories) {
          desired.channels
            .filter((c) => c.parentKey === cat.key)
            .forEach((c, i) => positions.push({ channel: ids.channels[c.key], position: i }));
        }
        await guild.channels.setPositions(positions);
        log('  sorted categories and channels');
        break;
      }
      case 'deleteChannel':
        await guild.channels.delete(a.id, REASON);
        log(`  deleted "${a.name}"`);
        break;
      default:
        throw new Error(`Unknown action ${a.kind}`);
    }
  }
  return ids;
}
