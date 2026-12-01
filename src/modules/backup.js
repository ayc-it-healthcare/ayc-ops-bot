import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import cron from 'node-cron';
import { AttachmentBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { audit, botLog } from '../lib/log.js';
import { remindOnce } from '../lib/reminders.js';
import { hourIn, todayIn } from '../lib/schedule.js';

// Nightly copy of the bot database: signed contracts, timesheets, onboarding and clients.
// The newest `keep` copies stay on the volume next to the database (DATA_DIR/backups), and each
// night's file is posted to #backups, which only Admin and Leadership can see.

const commands = [
  new SlashCommandBuilder().setName('backup').setDescription('Database backups (Leadership)')
    .addSubcommand((s) => s.setName('run').setDescription('Back up the bot database now and post it to #backups')),
].map((c) => c.toJSON());

const NAME = /^ayc-\d{4}-\d{2}-\d{2}\.db$/;
export const backupName = (date) => `ayc-${date}.db`;

// Backup files to delete so only the newest `keep` remain. Other files are left alone.
export const pruneList = (files, keep) => files.filter((f) => NAME.test(f)).sort().reverse().slice(keep);

// better-sqlite3's online backup: a consistent copy, even while the bot keeps writing.
export async function makeBackup(db, dir, date, keep) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, backupName(date));
  if (existsSync(file)) unlinkSync(file); // a second run the same day replaces the first
  await db.backup(file);
  for (const old of pruneList(readdirSync(dir), keep)) unlinkSync(join(dir, old));
  return { file, bytes: statSync(file).size };
}

const backupDir = (db) => {
  if (db.memory) throw new Error('The database is in memory, so there is nothing to back up.');
  return join(dirname(db.name), 'backups');
};

async function runBackup(ctx, by) {
  const cfg = ctx.config.backup;
  const date = todayIn(ctx.config.timezone);
  const { file, bytes } = await makeBackup(ctx.db, backupDir(ctx.db), date, cfg.keep);
  const channel = await ctx.channel(cfg.channel);
  const mb = bytes / 1024 / 1024;
  if (mb > cfg.maxUploadMb) {
    await channel.send(`⚠️ The ${date} backup is ${mb.toFixed(1)} MB, over Discord's ${cfg.maxUploadMb} MB limit, so it's only on the server. Time to send backups to Google Drive instead.`);
    return { date, bytes, posted: false };
  }
  await channel.send({
    content: `🗄️ Database backup for **${date}** (${Math.max(1, Math.round(bytes / 1024))} KB)${by ? `, run by <@${by.id}>` : ''}. It holds signed contracts, timesheets, onboarding and clients. Keep it inside Leadership.`,
    files: [new AttachmentBuilder(file, { name: backupName(date) })],
    allowedMentions: { parse: [] },
  });
  return { date, bytes, posted: true };
}

let task;
export default {
  name: 'backup',
  commands,

  async init(ctx) {
    const { hour } = ctx.config.backup;
    const nightly = () => remindOnce(ctx, `backup:${todayIn(ctx.config.timezone)}`, () => runBackup(ctx))
      .catch((e) => botLog(ctx, `⚠️ nightly backup failed: ${e.message}`));
    task = cron.schedule(`0 ${hour} * * *`, nightly, { timezone: ctx.config.timezone });
    // Catch up if the bot was down at backup time.
    if (hourIn(ctx.config.timezone) >= hour) await nightly();
  },

  async command(interaction, ctx) {
    if (!ctx.isStaff(interaction.member, ['leadership'])) {
      return interaction.reply({ content: 'Only Leadership and Admin can run backups.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await runBackup(ctx, interaction.user);
    await audit(ctx, { title: 'Manual database backup', user: interaction.user, fields: [{ name: 'Date', value: r.date }, { name: 'Size', value: `${Math.round(r.bytes / 1024)} KB` }] });
    return interaction.editReply(r.posted ? `Done. It's in <#${ctx.ids.channel(ctx.config.backup.channel)}>.` : 'Done, but the file was too big to post. See #backups.');
  },

  stop() {
    task?.stop();
  },
};
