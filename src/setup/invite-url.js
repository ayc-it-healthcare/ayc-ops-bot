// npm run invite-url: prints the link that adds AYC Bot to the server with exactly the
// permissions setup and the bot need (no Administrator).
import * as layout from '../../config/server.config.js';
import { requiredBotPermissions } from './layout.js';
import { flagNames } from '../lib/permissions.js';

const { DISCORD_CLIENT_ID, GUILD_ID } = process.env;
if (!DISCORD_CLIENT_ID) {
  console.error('Set DISCORD_CLIENT_ID in .env (Developer Portal > your app > General Information > Application ID).');
  process.exit(1);
}

const perms = requiredBotPermissions(layout);
const url = new URL('https://discord.com/oauth2/authorize');
url.searchParams.set('client_id', DISCORD_CLIENT_ID);
url.searchParams.set('scope', 'bot applications.commands');
url.searchParams.set('permissions', perms.toString());
if (GUILD_ID) {
  url.searchParams.set('guild_id', GUILD_ID);
  url.searchParams.set('disable_guild_select', 'true');
}
console.log(`Permissions (${flagNames(perms).length}): ${flagNames(perms).join(', ')}\n`);
console.log(url.toString());
