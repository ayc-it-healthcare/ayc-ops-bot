import { EmbedBuilder, MessageType } from 'discord.js';

// Pin a message and remove Discord's "AYC Bot pinned a message" notice, which is clutter in
// read-only channels.
export async function pinQuietly(message, reason) {
  await message.pin(reason);
  const recent = await message.channel.messages.fetch({ limit: 5 }).catch(() => new Map());
  for (const m of recent.values()) {
    if (m.type === MessageType.ChannelPinnedMessage && m.author.id === message.client.user.id && m.reference?.messageId === message.id) {
      await m.delete().catch(() => {});
    }
  }
}

// aycit.org palette
export const COLORS = {
  teal: 0x2D5D55,
  green: 0x3B9E70,
  amber: 0xA0701C,
  coral: 0xAA432C,
  blue: 0x5B8DEF,
  slate: 0x6A7573,
};

export async function audit(ctx, { title, description, fields = [], color = COLORS.teal, user }) {
  try {
    const embed = new EmbedBuilder().setTitle(title).setColor(color).setTimestamp();
    if (description) embed.setDescription(description);
    if (fields.length) embed.addFields(fields.map((f) => ({ inline: true, ...f, value: String(f.value || '—').slice(0, 1024) })));
    if (user) embed.setFooter({ text: `${user.username} · ${user.id}`, iconURL: user.displayAvatarURL() });
    const channel = await ctx.channel('audit-log');
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`audit log failed: ${err.message}`);
  }
}

export async function botLog(ctx, text) {
  console.log(text);
  try {
    const channel = await ctx.channel('bot-logs');
    await channel.send({ content: text.slice(0, 1900), allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`bot log failed: ${err.message}`);
  }
}

export const ts = (date = new Date(), style = 'f') => `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;
export const truncate = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
