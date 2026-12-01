import { ChannelType, OverwriteType } from 'discord.js';

// Compare the desired layout with a snapshot of the server and list the changes, in the order
// they must run. Pure: no Discord calls, so dry runs and tests share it.
//
// snapshot: {
//   everyone: { id, permissions }, botRoleId, botRolePosition,
//   roles:    [{ id, name, color, hoist, mentionable, permissions, position, managed }],
//   channels: [{ id, name, type, parentId, topic, position, overwrites: [{ id, type, allow, deny }] }],
// }
// map: config/guild-map.json from the last run ({ roles, categories, channels }: key -> id).
// Nothing is ever deleted unless deleteUnmanaged is set.
export function planLayout(desired, snapshot, map = {}, { deleteUnmanaged = false } = {}) {
  const actions = [];
  const blockers = [];
  const resolved = { roles: {}, categories: {}, channels: {} };

  // ---- Roles
  const rolesById = new Map(snapshot.roles.map((r) => [r.id, r]));
  const usedRoles = new Set();
  for (const want of desired.roles) {
    let have = rolesById.get(map.roles?.[want.key]);
    if (!have || have.managed) {
      have = snapshot.roles.find((r) => !r.managed && !usedRoles.has(r.id) && r.name === want.name);
    }
    if (!have) {
      actions.push({ kind: 'createRole', key: want.key, data: want });
      continue;
    }
    usedRoles.add(have.id);
    resolved.roles[want.key] = have.id;
    const changes = {};
    for (const field of ['name', 'color', 'hoist', 'mentionable', 'permissions']) {
      if (have[field] !== want[field]) changes[field] = want[field];
    }
    if (Object.keys(changes).length) actions.push({ kind: 'updateRole', key: want.key, id: have.id, changes });
    if (have.position >= snapshot.botRolePosition) {
      blockers.push(`Role "${have.name}" sits above AYC Bot's role. In Server Settings > Roles, drag "AYC Bot" above it.`);
    }
  }

  const existingRoles = desired.roles.filter((r) => resolved.roles[r.key]);
  const byPositionDesc = (a, b) => b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  const currentRoleOrder = existingRoles
    .map((r) => ({ key: r.key, ...rolesById.get(resolved.roles[r.key]) }))
    .sort(byPositionDesc)
    .map((r) => r.key);
  if (existingRoles.length !== desired.roles.length || currentRoleOrder.join() !== existingRoles.map((r) => r.key).join()) {
    actions.push({ kind: 'reorderRoles', order: desired.roles.map((r) => r.key) });
  }

  if (snapshot.everyone.permissions !== desired.everyonePermissions) {
    actions.push({ kind: 'updateEveryone', permissions: desired.everyonePermissions });
  }

  // Overwrites in the snapshot, translated to role keys ('@key' for people). Only the roles and
  // people setup manages are compared.
  const idToKey = new Map(Object.entries(resolved.roles).map(([k, id]) => [id, k]));
  idToKey.set(snapshot.everyone.id, 'everyone');
  idToKey.set(snapshot.botRoleId, 'bot');
  for (const p of desired.people ?? []) idToKey.set(p.id, `@${p.key}`);
  const changedOverwriteKeys = (want, haveList) => {
    const have = {};
    for (const ow of haveList) {
      const key = idToKey.get(ow.id);
      if (key && ow.type === (key.startsWith('@') ? OverwriteType.Member : OverwriteType.Role)) have[key] = ow;
    }
    return [...new Set([...Object.keys(want), ...Object.keys(have)])].filter((k) => {
      const a = want[k];
      const b = have[k];
      return !a || !b || a.allow !== b.allow || a.deny !== b.deny;
    });
  };

  // ---- Categories and channels
  const channelsById = new Map(snapshot.channels.map((c) => [c.id, c]));
  const usedChannels = new Set();
  const matchChannel = (mapId, name, type) => {
    let have = channelsById.get(mapId);
    if (have && (have.type !== type || usedChannels.has(have.id))) have = undefined;
    if (!have) have = snapshot.channels.find((c) => !usedChannels.has(c.id) && c.type === type && c.name === name);
    if (have) usedChannels.add(have.id);
    return have;
  };

  let reorder = false;
  for (const cat of desired.categories) {
    const have = matchChannel(map.categories?.[cat.key], cat.name, ChannelType.GuildCategory);
    if (!have) {
      actions.push({ kind: 'createCategory', key: cat.key, data: cat });
      reorder = true;
      continue;
    }
    resolved.categories[cat.key] = have.id;
    const changes = {};
    if (have.name !== cat.name) changes.name = cat.name;
    const ow = changedOverwriteKeys(cat.overwrites, have.overwrites);
    if (ow.length) changes.overwrites = ow;
    if (Object.keys(changes).length) actions.push({ kind: 'updateCategory', key: cat.key, id: have.id, changes });
  }

  for (const ch of desired.channels) {
    const have = matchChannel(map.channels?.[ch.key], ch.name, ch.type);
    if (!have) {
      actions.push({ kind: 'createChannel', key: ch.key, data: ch });
      reorder = true;
      continue;
    }
    resolved.channels[ch.key] = have.id;
    const changes = {};
    if (have.name !== ch.name) changes.name = ch.name;
    if (ch.kind !== 'voice' && (have.topic ?? null) !== (ch.topic ?? null)) changes.topic = ch.topic;
    const parentId = resolved.categories[ch.parentKey];
    if (!parentId || have.parentId !== parentId) {
      changes.parentKey = ch.parentKey;
      reorder = true;
    }
    const ow = changedOverwriteKeys(ch.overwrites, have.overwrites);
    if (ow.length) changes.overwrites = ow;
    if (Object.keys(changes).length) actions.push({ kind: 'updateChannel', key: ch.key, id: have.id, changes });
  }

  // Order: categories as listed, then channels as listed within each category.
  if (!reorder) {
    const sortPos = (ids) => ids
      .map((id) => channelsById.get(id))
      .sort((a, b) => a.position - b.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
      .map((c) => c.id);
    const wantCats = desired.categories.map((c) => resolved.categories[c.key]);
    const allCats = snapshot.channels.filter((c) => c.type === ChannelType.GuildCategory).map((c) => c.id);
    // Managed categories must come first, in config order.
    if (sortPos(allCats).slice(0, wantCats.length).join() !== wantCats.join()) reorder = true;
    for (const cat of desired.categories) {
      if (reorder) break;
      const inCat = desired.channels.filter((c) => c.parentKey === cat.key);
      for (const voice of [false, true]) {
        const want = inCat.filter((c) => (c.kind === 'voice') === voice).map((c) => resolved.channels[c.key]);
        if (sortPos(want).join() !== want.join()) reorder = true;
      }
    }
  }
  if (reorder) actions.push({ kind: 'reorderChannels' });

  // ---- Anything in the server that the config doesn't mention
  const unmanaged = snapshot.channels
    .filter((c) => !usedChannels.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, type: c.type }));
  if (deleteUnmanaged) {
    const isCat = (c) => c.type === ChannelType.GuildCategory;
    for (const c of [...unmanaged.filter((c) => !isCat(c)), ...unmanaged.filter(isCat)]) {
      actions.push({ kind: 'deleteChannel', id: c.id, name: c.name, type: c.type });
    }
  }

  return { actions, blockers, resolved, unmanaged };
}

// Human-readable lines for a plan.
export function describePlan(plan, desired) {
  const roleName = (key) => ({ everyone: '@everyone', bot: 'AYC Bot' })[key]
    ?? desired.roles.find((r) => r.key === key)?.name
    ?? desired.people?.find((p) => `@${p.key}` === key)?.name ?? key;
  const catName = (key) => desired.categories.find((c) => c.key === key)?.name ?? key;
  const chan = (key) => {
    const ch = desired.channels.find((c) => c.key === key);
    return ch.kind === 'voice' ? `🔊 ${ch.name}` : `#${ch.name}${ch.kind === 'forum' ? ' (forum)' : ''}`;
  };
  const changeText = (changes) => Object.entries(changes).map(([k, v]) => {
    if (k === 'overwrites') return `access for ${v.map(roleName).join(', ')}`;
    if (k === 'parentKey') return `move to ${catName(v)}`;
    if (k === 'permissions') return 'server-wide permissions';
    if (k === 'color') return `color #${v.toString(16).padStart(6, '0')}`;
    return k === 'topic' ? 'topic' : `${k} -> ${JSON.stringify(v)}`;
  }).join('; ');

  const lines = [];
  for (const a of plan.actions) {
    switch (a.kind) {
      case 'createRole': lines.push(`+ role      ${a.data.name}`); break;
      case 'updateRole': lines.push(`~ role      ${roleName(a.key)}: ${changeText(a.changes)}`); break;
      case 'reorderRoles': lines.push(`~ roles     order: ${a.order.map(roleName).join(' > ')}`); break;
      case 'updateEveryone': lines.push('~ @everyone server-wide permissions (no View Channels; access comes from categories)'); break;
      case 'createCategory': lines.push(`+ category  ${a.data.name}`); break;
      case 'updateCategory': lines.push(`~ category  ${catName(a.key)}: ${changeText(a.changes)}`); break;
      case 'createChannel': lines.push(`+ channel   ${catName(a.data.parentKey)} / ${chan(a.key)}`); break;
      case 'updateChannel': lines.push(`~ channel   ${chan(a.key)}: ${changeText(a.changes)}`); break;
      case 'reorderChannels': lines.push('~ channels  sort categories and channels into config order'); break;
      case 'deleteChannel': lines.push(`- delete    ${a.type === ChannelType.GuildCategory ? 'category' : 'channel'} "${a.name}"`); break;
      default: lines.push(`? ${a.kind}`);
    }
  }
  return lines;
}
