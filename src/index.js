// AYC Bot: npm start. Needs DISCORD_TOKEN and GUILD_ID; see .env.example.
import { Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import * as layout from '../config/server.config.js';
import * as config from '../config/bot.config.js';
import { createContext } from './lib/context.js';
import { openDb } from './lib/db.js';
import { loadMap } from './lib/guild-map.js';
import { botLog, ts } from './lib/log.js';
import { validateBotConfig, validateLayout } from './setup/layout.js';
import onboarding from './modules/onboarding.js';
import requests from './modules/requests.js';
import payroll from './modules/payroll.js';
import mail from './modules/mail.js';
import news from './modules/news.js';
import auditModule from './modules/audit.js';
import contracts from './modules/contracts.js';
import calendar from './modules/calendar.js';
import clients from './modules/clients.js';
import backup from './modules/backup.js';
import liaison from './modules/liaison.js';
import interviews from './modules/interviews.js';
import hours from './modules/hours.js';
import { accepts } from './lib/interactions.js';
import * as contractsConfig from '../config/contracts.config.js';
import { validateContracts } from './lib/contracts.js';

const modules = [onboarding, requests, payroll, mail, news, auditModule, contracts, calendar, clients, backup, liaison, interviews, hours];
const { DISCORD_TOKEN, GUILD_ID } = process.env;

const problems = [...validateLayout(layout), ...validateBotConfig(config, layout), ...validateContracts(contractsConfig, layout)];
if (problems.length) {
  console.error(`Config problems:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
if (!DISCORD_TOKEN || !GUILD_ID) {
  console.error('Set DISCORD_TOKEN and GUILD_ID (see .env.example).');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // privileged: enable "Server Members Intent" in the Developer Portal
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.AutoModerationExecution,
  ],
});

const db = openDb();
let ctx;

client.once(Events.ClientReady, async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.members.fetch(); // fills the member cache so role-change logs have a "before"
  ctx = createContext({ client, guild, db, layout, config, map: loadMap(guild.id) });

  await guild.commands.set(modules.flatMap((m) => m.commands ?? []));
  for (const m of modules) {
    try {
      await m.init?.(ctx);
    } catch (err) {
      await botLog(ctx, `⚠️ ${m.name} failed to start: ${err.message}`);
    }
  }

  const commit = process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7);
  console.log(`AYC Bot ready in "${guild.name}" as ${client.user.username}`);
  const status = await ctx.channel('bot-status').catch(() => null);
  await status?.send(`🟢 AYC Bot online ${ts()}${commit ? ` · \`${commit}\`` : ''}`).catch(() => {});
});

const commandOwner = new Map(modules.flatMap((m) => (m.commands ?? []).map((c) => [c.name, m])));

client.on(Events.InteractionCreate, async (interaction) => {
  if (!ctx || !accepts(interaction, ctx.guild.id, modules)) return;
  if (interaction.isAutocomplete()) {
    // Suggestions can't show an error to the user, so a failure just logs and offers nothing.
    await Promise.resolve(commandOwner.get(interaction.commandName)?.autocomplete?.(interaction, ctx))
      .catch((err) => { console.error(err); return interaction.respond([]).catch(() => {}); });
    return;
  }
  try {
    if (interaction.isChatInputCommand()) {
      await commandOwner.get(interaction.commandName)?.command(interaction, ctx);
    } else if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
      // customId format: "<module>:<action>:<args...>"
      const [name, action, ...args] = interaction.customId.split(':');
      await modules.find((m) => m.name === name)?.component?.(interaction, ctx, action, args);
    }
  } catch (err) {
    console.error(err);
    const what = interaction.isChatInputCommand() ? `/${interaction.commandName}` : interaction.customId;
    await botLog(ctx, `⚠️ ${what} failed for ${interaction.user.username}: ${err.message}`);
    const reply = { content: 'Something went wrong. The error was logged for the admins.', flags: MessageFlags.Ephemeral };
    await (interaction.deferred || interaction.replied ? interaction.followUp(reply) : interaction.reply(reply)).catch(() => {});
  }
});

process.on('unhandledRejection', (err) => {
  console.error(err);
  if (ctx) botLog(ctx, `⚠️ Unhandled error: ${err?.message ?? err}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal}: shutting down`);
  const status = ctx && await ctx.channel('bot-status').catch(() => null);
  await Promise.race([
    status?.send(`🔴 AYC Bot going offline ${ts()} (restart or deploy)`).catch(() => {}),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  await Promise.all(modules.map((m) => m.stop?.()));
  await client.destroy();
  db.close();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await client.login(DISCORD_TOKEN);
