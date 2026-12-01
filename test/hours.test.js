import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection } from 'discord.js';
import * as layout from '../config/server.config.js';
import * as config from '../config/bot.config.js';
import { openDb } from '../src/lib/db.js';
import { accepts } from '../src/lib/interactions.js';
import { csvCell, fieldList, fmtHours, moments, parseHours, promptWeek } from '../src/lib/hours.js';
import hours, { submitForm, weeklyCheck } from '../src/modules/hours.js';

const tz = 'America/Los_Angeles';
const cfg = config.hours;
const WEEK = '2026-11-16';
// Pacific standard time is UTC-8 in late November.
const FRI_1659 = new Date('2026-11-21T00:59:00Z');
const FRI_1700 = new Date('2026-11-21T01:00:00Z');
const SAT_NOON = new Date('2026-11-21T20:00:00Z');
const SUN_1659 = new Date('2026-11-23T00:59:00Z');
const SUN_1700 = new Date('2026-11-23T01:00:00Z');
const MON_NOON = new Date('2026-11-23T20:00:00Z');

function member(id, roles, { bot = false, dms = true } = {}) {
  const m = {
    id, displayName: `Name ${id}`, user: { id, bot, username: id }, roles: { cache: new Set(roles) }, dms: [],
    send: async (msg) => {
      if (!dms) throw new Error('Cannot send messages to this user');
      m.dms.push(msg);
      return {};
    },
  };
  return m;
}

// The team: who should and shouldn't get the Friday DM.
const team = () => [
  member('intern', ['employee', 'eng']),
  member('contractor', ['contractor', 'datasci']),
  member('closed', ['employee', 'research'], { dms: false }),
  member('founder', ['employee', 'leadership']),
  member('hrlead', ['employee', 'hr']),
  member('robot', ['employee'], { bot: true }),
  member('newbie', ['pending']),
];

function harness(members = team()) {
  const db = openDb(':memory:');
  const posts = {};
  const all = new Collection(members.map((m) => [m.id, m]));
  const hasRole = (m, ...keys) => keys.some((k) => m.roles.cache.has(k));
  return {
    db, layout, config, posts, members: all,
    guild: {
      ownerId: 'owner',
      members: {
        fetch: async (id) => {
          if (typeof id !== 'string') return all;
          if (!all.has(id)) throw new Error('Unknown Member');
          return all.get(id);
        },
      },
    },
    ids: { role: (k) => `R-${k}`, channel: (k) => k },
    channel: async (key) => ({ send: async (msg) => { (posts[key] ??= []).push(typeof msg === 'string' ? { content: msg } : msg); return {}; } }),
    hasRole,
    isStaff: (m, keys = []) => m.id === 'owner' || hasRole(m, 'admin', ...keys),
  };
}

// A form submission from the DM (no member there, as on Discord).
function formFrom(userId, values, { fromMessage = true } = {}) {
  const i = {
    guildId: null, member: null, user: { id: userId }, replies: [], updates: [],
    fields: { getTextInputValue: (id) => values[id] ?? '' },
    isFromMessage: () => fromMessage,
    reply: async (r) => { i.replies.push(r); },
    update: async (r) => { i.updates.push(r); },
  };
  return i;
}
const json = (msg) => msg.embeds.map((e) => (e.toJSON ? e.toJSON() : e));

test('weeks run Monday to Sunday; Friday 5 PM asks, Sunday 5 PM reports, either side of DST', () => {
  assert.equal(promptWeek('2026-11-20', cfg), WEEK); // Friday
  assert.equal(promptWeek('2026-11-22', cfg), WEEK); // Sunday
  assert.equal(promptWeek('2026-11-23', cfg), WEEK); // Monday: still the week last asked about
  assert.equal(promptWeek('2026-11-26', cfg), WEEK); // Thursday
  assert.equal(promptWeek('2026-11-27', cfg), '2026-11-23'); // next Friday
  const nov = moments(WEEK, cfg, tz);
  assert.equal(nov.promptAt.toISOString(), FRI_1700.toISOString());
  assert.equal(nov.hrAt.toISOString(), SUN_1700.toISOString());
  // Clocks go forward on Sunday 2026-03-08: Friday is still PST, Sunday is PDT.
  const mar = moments('2026-03-02', cfg, tz);
  assert.equal(mar.promptAt.toISOString(), '2026-03-07T01:00:00.000Z');
  assert.equal(mar.hrAt.toISOString(), '2026-03-09T00:00:00.000Z');
});

test('hours must be a plain number up to the weekly cap', () => {
  assert.equal(parseHours('12', 80), 12);
  assert.equal(parseHours(' 7.5 ', 80), 7.5);
  assert.equal(parseHours('0', 80), 0);
  for (const bad of ['81', 'abc', '-1', '12h', '', '1,5', '7.555']) assert.equal(parseHours(bad, 80), null, bad);
  assert.equal(fmtHours(7.5), '7.5');
  assert.equal(fmtHours(12), '12');
  assert.equal(csvCell('=SUM(A1)'), '"=SUM(A1)"');
  assert.equal(csvCell('a, "b"'), '"a, ""b"""');
  const long = fieldList(Array.from({ length: 200 }, (_, i) => `line number ${i}`));
  assert.ok(long.length <= 1024 && /…and \d+ more$/.test(long));
});

test('Friday 5 PM DMs everyone onboarded except Leadership, bots and pending, once, even after a restart', async () => {
  const ctx = harness();
  await weeklyCheck(ctx, FRI_1659);
  assert.ok(ctx.members.every((m) => m.dms.length === 0), 'nothing before 5 PM');

  await weeklyCheck(ctx, FRI_1700);
  const dmed = ctx.members.filter((m) => m.dms.length).map((m) => m.id).sort();
  assert.deepEqual(dmed, ['contractor', 'hrlead', 'intern']);
  const dm = ctx.members.get('intern').dms[0];
  assert.match(json(dm)[0].title, /Weekly hours · Mon, Nov 16 – Sun, Nov 22/);
  assert.equal(dm.components[0].toJSON().components[0].custom_id, `hours:open:${WEEK}`);

  const rows = ctx.db.prepare('SELECT user_id, dm_ok FROM hour_prompts ORDER BY user_id').all();
  assert.deepEqual(rows.map((r) => [r.user_id, r.dm_ok]), [['closed', 0], ['contractor', 1], ['hrlead', 1], ['intern', 1]]);
  assert.match(ctx.posts['bot-logs'][0].content, /asked 4 people .*1 with DMs closed/);

  // Later ticks, and a run that lost its "done" marker mid-way, send nobody a second DM.
  await weeklyCheck(ctx, SAT_NOON);
  ctx.db.prepare('DELETE FROM sent_reminders').run();
  await weeklyCheck(ctx, SAT_NOON);
  assert.equal(ctx.members.get('intern').dms.length, 1);
  assert.equal(ctx.members.get('closed').dms.length, 0);
});

test('the DM button opens the form for that week, even though DMs have no member', async () => {
  const ctx = harness();
  let shown = null;
  const press = (week, userId = 'intern') => {
    const i = { guildId: null, member: null, user: { id: userId }, replies: [], showModal: (m) => { shown = m.toJSON(); }, reply: async (r) => { i.replies.push(r); } };
    return hours.component(i, ctx, 'open', [week]).then(() => i);
  };
  await press(WEEK);
  assert.equal(shown.custom_id, `hours:submit:${WEEK}`);
  assert.ok(shown.components.length <= 5);
  shown = null;
  const future = await press('2099-01-05');
  assert.equal(shown, null);
  assert.match(future.replies[0].content, /hasn't started/);
  const gone = await press(WEEK, 'stranger');
  assert.match(gone.replies[0].content, /not in the AYC IT Healthcare server/);
});

test('the form saves hours and tasks, refuses bad hours and SSNs, and updates in place', async () => {
  const ctx = harness();
  const bad = formFrom('intern', { hours: 'lots', tasks: 'Built the intake form for the Meridian demo' });
  await submitForm(bad, ctx, WEEK, SAT_NOON);
  assert.match(bad.replies[0].content, /isn't a number of hours/);

  const ssn = formFrom('intern', { hours: '10', tasks: 'Entered patient 123-45-6789 into the sheet' });
  await submitForm(ssn, ctx, WEEK, SAT_NOON);
  assert.match(ssn.replies[0].content, /SSN or card number/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM hour_logs').get().n, 0);

  const ok = formFrom('intern', { hours: '12.5', tasks: 'Built the intake form for the Meridian demo', blockers: 'Waiting on API keys' });
  await submitForm(ok, ctx, WEEK, SAT_NOON);
  assert.match(json(ok.updates[0])[0].description, /Logged \*\*12\.5 h\*\*/);
  assert.equal(ok.updates[0].components[0].toJSON().components[0].label, 'Update');

  const again = formFrom('intern', { hours: '14', tasks: 'Built and tested the intake form' }, { fromMessage: false });
  await submitForm(again, ctx, WEEK, SAT_NOON);
  assert.match(again.replies[0].content, /Updated: 14 h/);
  const rows = ctx.db.prepare('SELECT * FROM hour_logs').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hours, 14);
  assert.equal(rows[0].blockers, null);
  assert.equal(rows[0].display_name, 'Name intern');
});

test('Sunday 5 PM tells HR once who is missing, whose DMs are closed, and any blockers, with a CSV', async () => {
  const ctx = harness();
  await weeklyCheck(ctx, FRI_1700);
  await submitForm(formFrom('intern', { hours: '12', tasks: 'Wrote the literature review', blockers: 'Need Drive access' }), ctx, WEEK, SAT_NOON);
  await submitForm(formFrom('hrlead', { hours: '6', tasks: 'Reviewed intern agreements' }), ctx, WEEK, SAT_NOON);

  await weeklyCheck(ctx, SUN_1659);
  assert.equal(ctx.posts['hr-team'], undefined);
  await weeklyCheck(ctx, SUN_1700);
  await weeklyCheck(ctx, MON_NOON);
  assert.equal(ctx.posts['hr-team'].length, 1);

  const post = ctx.posts['hr-team'][0];
  assert.match(post.content, /^<@&R-hr> Weekly hours for \*\*Mon, Nov 16 – Sun, Nov 22\*\*: 2 of 4 logged\. Please check in with the 2/);
  assert.deepEqual(post.allowedMentions, { roles: ['R-hr'] });
  const fields = Object.fromEntries(json(post)[0].fields.map((f) => [f.name, f.value]));
  assert.equal(fields['Not logged (1)'], '<@contractor>');
  assert.equal(fields['DMs closed (1): reach them directly'], '<@closed>');
  assert.match(fields['Blockers raised (1)'], /Name intern\*\*: Need Drive access/);
  assert.match(fields['Logged (2)'], /Name hrlead: 6 h\nName intern: 12 h/);
  const csv = post.files[0].attachment.toString();
  assert.equal(post.files[0].name, `hours-${WEEK}.csv`);
  assert.match(csv, /Name intern,intern,Software Engineering,2026-11-16,12,Wrote the literature review,Need Drive access,/);
  assert.match(csv, /Name closed,closed,Research,2026-11-16,,NOT LOGGED \(DMs closed\)/);
  assert.equal(post.components[0].toJSON().components[0].custom_id, `hours:remind:${WEEK}`);

  // A late entry from someone on the list tells HR it's handled, without pinging anyone.
  await submitForm(formFrom('contractor', { hours: '3', tasks: 'Cleaned the survey data' }), ctx, WEEK, MON_NOON);
  const late = ctx.posts['hr-team'][1];
  assert.match(late.content, /Late entry: <@contractor> logged 3 h/);
  assert.deepEqual(late.allowedMentions, { parse: [] });
});

test('no HR follow-up for a week nobody was asked about (a mid-week deploy)', async () => {
  const ctx = harness();
  await weeklyCheck(ctx, new Date('2026-11-17T20:00:00Z')); // Tuesday: last week's Sunday has passed
  assert.equal(ctx.posts['hr-team'], undefined);
  assert.ok(ctx.members.every((m) => m.dms.length === 0));
});

test('HR can DM the missing a reminder, at most once a day each; others cannot', async () => {
  const ctx = harness();
  await weeklyCheck(ctx, FRI_1700);
  const press = async (userId) => {
    const i = {
      guildId: null, member: null, user: { id: userId }, replies: [], edits: [],
      reply: async (r) => { i.replies.push(r); }, deferReply: async () => {}, editReply: async (r) => { i.edits.push(r); },
    };
    await hours.component(i, ctx, 'remind', [WEEK]);
    return i;
  };
  const refused = await press('intern');
  assert.match(refused.replies[0].content, /Only HR and Leadership/);

  const first = await press('hrlead');
  assert.match(first.edits[0], /Reminded 3 people\. 1 couldn't be reached/);
  assert.match(json(ctx.members.get('intern').dms[1])[0].description, /^Reminder:/);
  const second = await press('founder');
  assert.match(second.edits[0], /Reminded 0 people\. 4 already got a reminder today/);
});

test('DM buttons and forms reach only modules that opt in', () => {
  const modules = [hours, { name: 'contracts' }];
  const ix = (guildId, customId, kind = 'component') => ({
    guildId, customId,
    isMessageComponent: () => kind === 'component', isModalSubmit: () => kind === 'modal',
  });
  assert.ok(accepts(ix('G', 'contracts:sign:1'), 'G', modules));
  assert.ok(!accepts(ix('OTHER', 'hours:open:2026-11-16'), 'G', modules));
  assert.ok(accepts(ix(null, 'hours:open:2026-11-16'), 'G', modules));
  assert.ok(accepts(ix(null, 'hours:submit:2026-11-16', 'modal'), 'G', modules));
  assert.ok(!accepts(ix(null, 'contracts:sign:1'), 'G', modules));
  assert.ok(!accepts(ix(null, undefined, 'command'), 'G', modules));
});
