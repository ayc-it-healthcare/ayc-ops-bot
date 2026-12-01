// Which interactions the bot handles: anything from its own server, plus buttons and forms used
// in DMs by modules that opt in with `dm: true` (the weekly hours check-in). Slash commands are
// registered for the server only, so none arrive from DMs.
export function accepts(interaction, guildId, modules) {
  if (interaction.guildId === guildId) return true;
  if (interaction.guildId) return false;
  if (!(interaction.isMessageComponent?.() || interaction.isModalSubmit?.())) return false;
  const name = String(interaction.customId ?? '').split(':')[0];
  return modules.some((m) => m.dm && m.name === name);
}
