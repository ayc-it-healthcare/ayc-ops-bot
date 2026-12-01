// npm run setup [-- --dry-run] [-- --delete-unmanaged]
// Makes the Discord server match config/server.config.js. Safe to re-run.
import { fileURLToPath } from 'node:url';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import * as layout from '../../config/server.config.js';
import * as botConfig from '../../config/bot.config.js';
import { flagNames } from '../lib/permissions.js';
import { loadMap, saveMap } from '../lib/guild-map.js';
import { buildDesired, requiredBotPermissions, validateBotConfig, validateLayout } from './layout.js';
import { describePlan, planLayout } from './plan.js';
import { snapshotGuild } from './snapshot.js';
import { applyLayout } from './apply.js';
import { syncAutomod, syncContent, syncOwnerRole, syncSettings, syncWebhooks, WEBHOOKS_URL } from './extras.js';

const args = new Set(process.argv.slice(2));
const dry = args.has('--dry-run');
const deleteUnmanaged = args.has('--delete-unmanaged');
const { DISCORD_TOKEN, GUILD_ID } = process.env;

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

const problems = [...validateLayout(layout), ...validateBotConfig(botConfig, layout)];
if (problems.length) fail(`Config problems:\n  - ${problems.join('\n  - ')}`);
if (!DISCORD_TOKEN || !GUILD_ID) fail('Set DISCORD_TOKEN and GUILD_ID in .env (see .env.example).');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const ready = new Promise((resolve) => client.once(Events.ClientReady, resolve));
await client.login(DISCORD_TOKEN);
await ready;

try {
  const guild = await client.guilds.fetch(GUILD_ID).catch((err) => {
    if (err.code === 10004 || err.code === 50001) {
      fail(`AYC Bot isn't in server ${GUILD_ID} yet (or GUILD_ID is wrong).\n  Invite it with the link from \`npm run invite-url\`, then run this again.`);
    }
    throw err;
  });
  console.log(`${dry ? 'DRY RUN: nothing will change.' : 'Applying'} config to "${guild.name}"\n`);

  const me = await guild.members.fetchMe();
  const missing = requiredBotPermissions(layout) & ~me.permissions.bitfield;
  if (missing && !me.permissions.has('Administrator')) {
    fail(`AYC Bot is missing permissions: ${flagNames(missing).join(', ')}.\n  Re-invite it with the URL from \`npm run invite-url\`.`);
  }

  const desired = buildDesired(layout);
  const map = loadMap(guild.id);
  map.guildId = guild.id;
  const plan = planLayout(desired, await snapshotGuild(guild), map, { deleteUnmanaged });
  if (plan.blockers.length) fail(plan.blockers.join('\n  '));

  const layoutLines = describePlan(plan, desired);
  console.log(`Roles and channels (${layoutLines.length} change${layoutLines.length === 1 ? '' : 's'}):`);
  console.log(layoutLines.length ? layoutLines.map((l) => `  ${l}`).join('\n') : '  up to date');

  const ids = dry
    ? { ...plan.resolved }
    : await applyLayout(guild, desired, plan, (l) => console.log(l));
  map.roles = ids.roles;
  map.categories = ids.categories;
  map.channels = ids.channels;

  const ctx = { guild, client, layout, map, ids, dry };
  const steps = [
    ['Server settings', syncSettings],
    ['Owner role', syncOwnerRole],
    ['AutoMod', syncAutomod],
    ['Webhooks', syncWebhooks],
    ['Starter messages', syncContent],
  ];
  let total = layoutLines.length;
  for (const [title, step] of steps) {
    const lines = await step(ctx);
    total += lines.length;
    console.log(`\n${title}:`);
    console.log(lines.length ? lines.map((l) => `  ${l}`).join('\n') : '  up to date');
  }

  if (plan.unmanaged.length) {
    console.log(`\nNot in the config${deleteUnmanaged ? ' (deleted)' : ' (left alone; --delete-unmanaged removes them)'}:`);
    console.log(plan.unmanaged.map((c) => `  - ${c.name}`).join('\n'));
  }

  if (dry) {
    console.log(`\n${total} change${total === 1 ? '' : 's'} planned. Run \`npm run setup\` to apply.`);
  } else {
    saveMap(map);
    console.log(`\n✔ Done. ${total} change${total === 1 ? '' : 's'} applied. IDs saved to config/guild-map.json.`);
    if (Object.keys(map.webhooks).length) console.log(`  Webhook URLs: ${fileURLToPath(WEBHOOKS_URL)} (keep private)`);
  }
} finally {
  await client.destroy();
}
