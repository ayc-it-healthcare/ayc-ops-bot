// Plain-object view of the server for planLayout().
export async function snapshotGuild(guild) {
  await guild.roles.fetch();
  await guild.channels.fetch();
  const me = await guild.members.fetchMe();
  const botRole = me.roles.botRole ?? me.roles.highest;

  return {
    everyone: { id: guild.id, permissions: guild.roles.everyone.permissions.bitfield },
    botRoleId: botRole.id,
    botRolePosition: me.roles.highest.position,
    roles: guild.roles.cache
      .filter((r) => r.id !== guild.id)
      .map((r) => ({
        id: r.id,
        name: r.name,
        color: r.colors?.primaryColor ?? 0,
        hoist: r.hoist,
        mentionable: r.mentionable,
        permissions: r.permissions.bitfield,
        position: r.position,
        managed: r.managed,
      })),
    channels: guild.channels.cache
      .filter((c) => !c.isThread())
      .map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        parentId: c.parentId ?? null,
        topic: c.topic ?? null,
        position: c.position,
        overwrites: c.permissionOverwrites.cache.map((o) => ({
          id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield,
        })),
      })),
  };
}
