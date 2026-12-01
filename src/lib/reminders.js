// Post something at most once per key, even across restarts. The key is claimed first so a
// restart mid-post doesn't repeat it, and released if posting fails so the next run retries.
export async function remindOnce(ctx, key, post) {
  if (!ctx.db.once(key)) return;
  try {
    await post();
  } catch (err) {
    ctx.db.prepare('DELETE FROM sent_reminders WHERE key = ?').run(key);
    throw err;
  }
}

// Send to a channel by key, optionally tagging one role.
export async function postTo(ctx, channelKey, roleKey, content, embeds = []) {
  const roleId = roleKey && ctx.ids.role(roleKey);
  const channel = await ctx.channel(channelKey);
  await channel.send({
    content: roleId ? `<@&${roleId}> ${content}` : content,
    embeds, allowedMentions: { roles: roleId ? [roleId] : [] },
  });
}
