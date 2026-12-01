import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// config/guild-map.json: config keys -> Discord IDs, written by setup and read by the bot.
// IDs aren't secrets, so the file is committed and Railway gets it with the code.
export const MAP_URL = new URL('../../config/guild-map.json', import.meta.url);

const EMPTY = { guildId: null, roles: {}, categories: {}, channels: {}, webhooks: {}, automod: {}, messages: {} };

export function loadMap(guildId) {
  if (!existsSync(MAP_URL)) return structuredClone(EMPTY);
  const map = { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(MAP_URL, 'utf8')) };
  // A map from a different server is useless; start fresh rather than mis-match IDs.
  if (guildId && map.guildId && map.guildId !== guildId) return { ...structuredClone(EMPTY), guildId };
  return map;
}

export function saveMap(map) {
  writeFileSync(MAP_URL, `${JSON.stringify(map, null, 2)}\n`);
}
