import { PermissionFlagsBits as P } from 'discord.js';

export const bits = (list = []) => list.reduce((acc, flag) => acc | BigInt(flag), 0n);

const VIEW = [P.ViewChannel, P.ReadMessageHistory];
const NO_POSTING = [P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.CreatePrivateThreads];
const WRITE = [...VIEW, P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads];
const MANAGE = [...WRITE, P.CreatePrivateThreads, P.ManageMessages, P.PinMessages, P.ManageThreads, P.MentionEveryone];

// Each level is a channel permission overwrite. Overwrites only allow or deny; anything not
// listed falls through to the server-wide role permissions in server.config.js.
export const LEVELS = {
  hidden: { allow: [], deny: [P.ViewChannel] },
  read: { allow: VIEW, deny: NO_POSTING },
  discuss: {
    allow: [...VIEW, P.CreatePublicThreads, P.SendMessagesInThreads],
    deny: [P.SendMessages, P.CreatePrivateThreads],
  },
  reply: {
    allow: [...VIEW, P.SendMessagesInThreads],
    deny: [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads],
  },
  write: { allow: WRITE, deny: [] },
  manage: { allow: MANAGE, deny: [] },
  // The bot also needs voice-channel and embed rights wherever it can see.
  bot: { allow: [...MANAGE, P.EmbedLinks, P.AttachFiles, P.Connect], deny: [] },
};

export const CATEGORY_DEFAULTS = { everyone: 'hidden', bot: 'bot', admin: 'manage', leadership: 'write' };

// Merge access maps left to right; 'none' removes an inherited entry.
export function mergeAccess(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [key, level] of Object.entries(map ?? {})) {
      if (level === 'none') delete out[key];
      else out[key] = level;
    }
  }
  return out;
}

// { roleKey: level } -> { roleKey: { allow: bigint, deny: bigint } }
export function overwritesFor(access) {
  const out = {};
  for (const [key, level] of Object.entries(access)) {
    const def = LEVELS[level];
    if (!def) throw new Error(`Unknown access level "${level}" for "${key}"`);
    out[key] = { allow: bits(def.allow), deny: bits(def.deny) };
  }
  return out;
}

// Discord's permission algorithm for one member in one channel, using role keys instead of IDs.
// Used by tests to check who can see what, like "View Server As Role". `person` is a key from
// `people`; their own overwrite ('@key') applies last, as Discord's member overwrites do.
export function effectivePermissions({ everyone, rolePerms, overwrites, memberRoles, person }) {
  let perms = everyone;
  for (const key of memberRoles) perms |= rolePerms[key] ?? 0n;
  if (perms & P.Administrator) return ~0n;

  const ev = overwrites.everyone;
  if (ev) perms = (perms & ~ev.deny) | ev.allow;

  let allow = 0n;
  let deny = 0n;
  for (const key of memberRoles) {
    const ow = overwrites[key];
    if (!ow) continue;
    allow |= ow.allow;
    deny |= ow.deny;
  }
  perms = (perms & ~deny) | allow;
  const own = person && overwrites[`@${person}`];
  if (own) perms = (perms & ~own.deny) | own.allow;
  if (!(perms & P.ViewChannel)) return 0n;
  return perms;
}

export const has = (perms, flag) => (perms & BigInt(flag)) === BigInt(flag);

// Names of the flags set in a bitfield, for readable output.
export function flagNames(value) {
  return Object.entries(P)
    .filter(([, flag]) => (value & flag) === flag && flag !== 0n)
    .map(([name]) => name);
}
