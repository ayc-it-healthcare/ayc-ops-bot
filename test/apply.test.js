import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, Collection, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import * as layout from '../config/server.config.js';
import { buildDesired } from '../src/setup/layout.js';
import { planLayout } from '../src/setup/plan.js';
import { applyLayout } from '../src/setup/apply.js';
import { snapshotGuild } from '../src/setup/snapshot.js';

// Just enough of a discord.js Guild to run applyLayout and snapshotGuild in memory.
function fakeGuild() {
  let nextId = 100;
  const id = () => String(nextId++);
  const roles = new Collection();
  const channels = new Collection();
  const calls = [];

  const makeRole = (data) => ({
    managed: false, hoist: false, mentionable: false, colors: { primaryColor: 0 }, permissions: { bitfield: 0n }, ...data,
    async setPermissions(bits) { this.permissions = { bitfield: BigInt(bits) }; },
  });
  const everyone = makeRole({ id: '1', name: '@everyone', position: 0 });
  const bot = makeRole({ id: '2', name: 'AYC Bot', position: 1, managed: true });
  roles.set('1', everyone).set('2', bot);

  const toOverwrites = (list = []) => new Collection(list.map((o) => [o.id, {
    id: o.id, type: o.type, allow: { bitfield: BigInt(o.allow) }, deny: { bitfield: BigInt(o.deny) },
  }]));
  const makeChannel = (data) => {
    const ch = {
      topic: null, parentId: null, position: 0, ...data,
      isThread: () => false,
      async edit(opts) {
        calls.push(['editChannel', ch.name]);
        if (opts.name) ch.name = opts.name;
        if ('topic' in opts) ch.topic = opts.topic;
        if (opts.parent !== undefined) ch.parentId = opts.parent;
        if (opts.permissionOverwrites) ch.permissionOverwrites = { cache: toOverwrites(opts.permissionOverwrites) };
        return ch;
      },
    };
    ch.permissionOverwrites = { cache: toOverwrites(data.overwrites) };
    return ch;
  };

  const guild = {
    id: '1',
    roles: {
      cache: roles, everyone,
      async fetch() { return roles; },
      async create(opts) {
        calls.push(['createRole', opts.name]);
        for (const r of roles.values()) if (r.position >= 1) r.position += 1; // new roles land at the bottom
        const r = makeRole({ id: id(), name: opts.name, hoist: opts.hoist, mentionable: opts.mentionable, position: 1,
          colors: { primaryColor: opts.colors?.primaryColor ?? 0 }, permissions: { bitfield: BigInt(opts.permissions) } });
        roles.set(r.id, r);
        return r;
      },
      async edit(roleId, opts) {
        const r = roles.get(roleId);
        Object.assign(r, opts.name ? { name: opts.name } : {}, 'hoist' in opts ? { hoist: opts.hoist } : {});
        if (opts.permissions !== undefined) r.permissions = { bitfield: BigInt(opts.permissions) };
        if (opts.colors) r.colors = { primaryColor: opts.colors.primaryColor };
        return r;
      },
      async setPositions(list) {
        for (const { role, position } of list) {
          assert.ok(Number.isInteger(position) && position < bot.position, `role position ${position} must be below the bot`);
          roles.get(role).position = position;
        }
      },
    },
    channels: {
      cache: channels,
      async fetch(channelId) { return channelId ? channels.get(channelId) : channels; },
      async create(opts) {
        calls.push(['createChannel', opts.name]);
        const ch = makeChannel({ id: id(), name: opts.name, type: opts.type, parentId: opts.parent ?? null, topic: opts.topic ?? null, overwrites: opts.permissionOverwrites });
        channels.set(ch.id, ch);
        return ch;
      },
      async setPositions(list) {
        for (const { channel, position, parent } of list) {
          assert.ok(Number.isInteger(position), `position for ${channel} must be an integer, got ${position}`);
          assert.equal(parent, undefined, 'Discord allows at most one parent change per bulk update');
          const ch = channels.get(channel);
          ch.position = position;
          if (parent !== undefined) ch.parentId = parent;
        }
      },
      async delete(channelId) { channels.delete(channelId); },
    },
    members: {
      async fetchMe() { return { roles: { botRole: bot, highest: bot }, permissions: { bitfield: ~0n } }; },
    },
  };
  // Discord's defaults on a brand-new server.
  const textCat = makeChannel({ id: '10', name: 'Text Channels', type: ChannelType.GuildCategory, position: 0 });
  const general = makeChannel({
    id: '11', name: 'general', type: ChannelType.GuildText, parentId: '10',
    // A hand-made member overwrite; setup must keep it.
    overwrites: [{ id: '999', type: OverwriteType.Member, allow: P.ViewChannel, deny: 0n }],
  });
  channels.set('10', textCat).set('11', general);
  return { guild, calls };
}

const desired = buildDesired(layout);
const quiet = () => {};

test('apply on a fresh server, then a second plan has nothing to do', async () => {
  const { guild, calls } = fakeGuild();
  const first = planLayout(desired, await snapshotGuild(guild));
  const ids = await applyLayout(guild, desired, first, quiet);

  assert.equal(calls.filter(([k]) => k === 'createRole').length, desired.roles.length);
  assert.equal(calls.filter(([k]) => k === 'createChannel').length, desired.categories.length + desired.channels.length - 1, '#general reused');
  assert.equal(ids.channels.general, '11');

  const map = { roles: ids.roles, categories: ids.categories, channels: ids.channels };
  const second = planLayout(desired, await snapshotGuild(guild), map);
  assert.deepEqual(second.actions, [], 'second run is a no-op');
  assert.deepEqual(second.unmanaged.map((c) => c.name), ['Text Channels']);

  // The hand-made member overwrite on #general survived.
  assert.ok(guild.channels.cache.get('11').permissionOverwrites.cache.has('999'));
  // Roles ended up in config order, all below the bot.
  const order = [...guild.roles.cache.values()].filter((r) => !r.managed && r.id !== '1').sort((a, b) => b.position - a.position).map((r) => r.name);
  assert.deepEqual(order, desired.roles.map((r) => r.name));
  assert.ok(guild.roles.cache.get('2').position > Math.max(...[...guild.roles.cache.values()].filter((r) => !r.managed).map((r) => r.position)));
  // @everyone can't see channels server-wide.
  assert.equal(guild.roles.everyone.permissions.bitfield & P.ViewChannel, 0n);
});

test('--delete-unmanaged removes leftover defaults only', async () => {
  const { guild } = fakeGuild();
  const ids = await applyLayout(guild, desired, planLayout(desired, await snapshotGuild(guild)), quiet);
  const plan = planLayout(desired, await snapshotGuild(guild), ids, { deleteUnmanaged: true });
  assert.deepEqual(plan.actions.map((a) => [a.kind, a.name]), [['deleteChannel', 'Text Channels']]);
  await applyLayout(guild, desired, plan, quiet);
  assert.ok(!guild.channels.cache.has('10'));
  assert.ok(guild.channels.cache.has('11'));
});
