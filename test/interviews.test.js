import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as config from '../config/bot.config.js';
import * as layout from '../config/server.config.js';
import { openDb } from '../src/lib/db.js';
import { clock, dateRules, freeAt, freeSlots, mondayOf, pickInterviewer, reschedulePlan, targetWeek, wallTime } from '../src/lib/interviews.js';
import { rememberApplicant } from '../src/lib/wellfound.js';
import { parseWhen2meet } from '../src/lib/when2meet.js';
import { poll, remindSoon, sync } from '../src/modules/interviews.js';

const TZ = 'America/Los_Angeles';
const SUNDAY_1978 = Date.UTC(1978, 10, 12) / 1000; // when2meet's days-of-the-week reference week

// A when2meet page cut down to its data. Each slot is [weekday, 'H:MM', [indexes into names]].
function page(names, slots) {
  const js = names.map((n, i) => `PeopleNames[${i}] = '${n.replace(/'/g, "\\'")}';PeopleIDs[${i}] = ${1000 + i};`);
  slots.forEach(([weekday, time, who], i) => {
    const [h, m] = time.split(':').map(Number);
    js.push(`TimeOfSlot[${i}]=${SUNDAY_1978 + weekday * 86400 + h * 3600 + m * 60};`, `AvailableAtSlot[${i}]=new Array();`);
    for (const p of who) js.push(`AvailableAtSlot[${i}].push(${1000 + p});`);
  });
  return `<script type="text/javascript">${js.join('\n')}</script>`;
}
// 15-minute slots from `from` up to `to` on one weekday.
const range = (weekday, from, to, who) => {
  const min = (t) => t.split(':').reduce((h, m) => Number(h) * 60 + Number(m));
  const out = [];
  for (let m = min(from); m < min(to); m += 15) out.push([weekday, `${Math.floor(m / 60)}:${m % 60}`, who]);
  return out;
};

const interviewers = [{ person: 'ann', when2meet: 'Ann' }, { person: 'bo', when2meet: "Bo O'Neil" }];

test('when2meet: who is free in each slot of a days-of-the-week event', () => {
  assert.equal(SUNDAY_1978 + 6 * 3600, 279698400, "the live page's first slot is Sunday 6 AM");
  const grid = parseWhen2meet(page(['Ann', "Bo O'Neil"], [[0, '6:00', [0]], [1, '9:15', [0, 1]], [6, '21:45', []]]));
  assert.deepEqual(grid.people, ['Ann', "Bo O'Neil"]);
  assert.deepEqual(grid.slots, [
    { weekday: 0, minute: 360, free: ['Ann'] },
    { weekday: 1, minute: 555, free: ['Ann', "Bo O'Neil"] },
    { weekday: 6, minute: 1305, free: [] },
  ]);
  assert.throws(() => parseWhen2meet('<html>Not found</html>'), /No time slots/);
  assert.throws(() => parseWhen2meet('TimeOfSlot[0]=1793520000;'), /specific dates/);
});

test('the Sunday 8 PM run opens next week; before it, or midweek, the current week', () => {
  assert.equal(targetWeek(new Date('2026-11-02T03:59:00Z'), TZ, 20), '2026-10-26', 'Sunday 7:59 PM');
  assert.equal(targetWeek(new Date('2026-11-02T04:00:00Z'), TZ, 20), '2026-11-02', 'Sunday 8:00 PM');
  assert.equal(targetWeek(new Date('2026-10-28T17:00:00Z'), TZ, 20), '2026-10-26', 'Wednesday');
  assert.equal(mondayOf('2026-11-01'), '2026-10-26');
  assert.equal(mondayOf('2026-10-26'), '2026-10-26');
});

test('Calendly times are read in Pacific time on both sides of the DST change', () => {
  assert.deepEqual(wallTime('2026-10-27T16:00:00Z', TZ), { date: '2026-10-27', weekday: 2, minute: 540 });
  assert.deepEqual(wallTime('2026-11-02T17:00:00Z', TZ), { date: '2026-11-02', weekday: 1, minute: 540 });
});

test('open hours: only times one interviewer covers for the whole interview', () => {
  const grid = parseWhen2meet(page(['Ann', "Bo O'Neil", 'Stranger'], [
    ...range(1, '9:00', '12:00', [0]), ...range(1, '12:00', '13:00', [1]), // Monday: Ann then Bo, back to back
    ...range(2, '10:00', '10:15', [0, 2]), // Tuesday: too short for a 30-minute interview
    ...range(3, '9:00', '10:00', [0]), ...range(3, '9:30', '11:00', [1]), // Wednesday: overlapping
  ]));
  const free = freeSlots(grid, interviewers);
  assert.deepEqual([...free.keys()], ['ann', 'bo'], 'people not in the config are ignored');
  assert.deepEqual(freeAt(free, 1, 11 * 60 + 45, 30), [], 'Ann leaves at 12, Bo starts at 12');
  assert.deepEqual(freeAt(free, 1, 9 * 60 + 20, 30), ['ann'], 'an off-grid start needs every slot it touches');

  const rules = dateRules(free, '2026-10-26', 30);
  assert.deepEqual(rules.map((r) => r.date), ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
  assert.ok(rules.every((r) => r.type === 'date'));
  // Monday's second interval starts a slot late, so Calendly can't join it to the first and
  // offer 11:45, which nobody covers.
  assert.deepEqual(rules[0].intervals, [{ from: '09:00', to: '12:00' }, { from: '12:15', to: '13:00' }]);
  assert.deepEqual(rules[1].intervals, []);
  assert.deepEqual(rules[2].intervals, [{ from: '09:00', to: '11:00' }]);
  assert.ok(rules.slice(3).every((r) => !r.intervals.length));

  // Whatever Calendly offers inside an interval, somebody covers all of it.
  const min = (t) => t.split(':').reduce((h, m) => Number(h) * 60 + Number(m));
  for (const r of rules) {
    const weekday = new Date(`${r.date}T00:00:00Z`).getUTCDay();
    for (const i of r.intervals) {
      for (let t = min(i.from); t + 30 <= min(i.to); t += 15) assert.ok(freeAt(free, weekday, t, 30).length, `${r.date} ${t}`);
    }
  }
});

test('interviews go to the free person with the fewest that week, then fewest overall, then longest waiting', () => {
  const three = [...interviewers, { person: 'cy', when2meet: 'Cy' }];
  const row = (interviewer, date, assigned_at = `${date} 09:00:00`, status = 'active') => ({ interviewer, date, assigned_at, status });
  const week = '2026-10-26';
  const rows = [
    row('ann', '2026-10-27'), row('ann', '2026-10-28'), row('bo', '2026-10-29'),
    ...['2026-09-01', '2026-09-02', '2026-09-03'].map((d) => row('cy', d)),
  ];
  assert.equal(pickInterviewer(['ann', 'bo', 'cy'], three, rows, week), 'cy', 'none this week, though the most overall');
  assert.equal(pickInterviewer(['ann', 'bo'], three, rows, week), 'bo');
  const lastWeek = [row('ann', '2026-10-20', '2026-10-01 10:00:00'), row('bo', '2026-10-21', '2026-10-10 10:00:00')];
  assert.equal(pickInterviewer(['bo', 'ann'], three, lastWeek, week), 'ann', 'tied on counts: the one assigned longest ago');
  assert.equal(pickInterviewer(['bo', 'ann'], three, [], week), 'ann', 'all tied: config order');
  assert.equal(pickInterviewer(['ann', 'bo'], three, [row('bo', '2026-10-27', undefined, 'canceled')], week), 'ann', 'cancelled ones count for nothing');
  assert.equal(pickInterviewer([], three, rows, week), null);
});

test('clock times read like 9 AM and 1:30 PM', () => {
  assert.equal(clock('09:00'), '9 AM');
  assert.equal(clock('13:30'), '1:30 PM');
  assert.equal(clock('12:00'), '12 PM');
  assert.equal(clock('00:15'), '12:15 AM');
});

// ---- The module against a fake Calendly and Discord

const CALENDLY = 'https://api.calendly.com';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Calendly and the when2meet behind a fetch stand-in, and Discord channels that record posts.
function harness(t, slots) {
  const cal = { slots, patches: [], events: [], canceled: new Set() };
  const names = config.interviews.interviewers.map((i) => i.when2meet);
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname.endsWith('when2meet.com')) {
      if (cal.when2meetDown) throw new Error('when2meet is down');
      return new Response(page(names, cal.slots));
    }
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    const path = url.pathname;
    if (path === '/users/me') return json({ resource: { uri: `${CALENDLY}/users/U1` } });
    if (path === '/event_types') {
      assert.equal(url.searchParams.get('user'), `${CALENDLY}/users/U1`);
      return json({ collection: [
        { name: 'AYC Interview', active: false, uri: `${CALENDLY}/event_types/E0`, duration: 30, scheduling_url: 'https://calendly.com/ayc/new-meeting' },
        { name: config.interviews.eventName, active: true, uri: `${CALENDLY}/event_types/E1`, duration: 30, scheduling_url: 'https://calendly.com/ayc/30min' },
        ...config.interviews.laterRounds.map((r, i) => ({ name: r.eventName, active: true, uri: `${CALENDLY}/event_types/R${i}`, duration: 45 })),
      ] });
    }
    if (path === '/event_type_availability_schedules' && init.method === 'PATCH') {
      cal.patches.push({ eventType: url.searchParams.get('event_type'), body: JSON.parse(init.body) });
      return json({});
    }
    if (path === '/scheduled_events') return json({ collection: cal.events.filter((e) => !cal.canceled.has(e.uri)), pagination: {} });
    const m = /^\/scheduled_events\/(\w+)(\/invitees)?$/.exec(path);
    if (m?.[2]) return json({ collection: [{ name: `Applicant ${m[1]}`, email: `${m[1].toLowerCase()}@example.com`, questions_and_answers: [] }] });
    if (m) return json({ resource: { status: cal.canceled.has(`${CALENDLY}/scheduled_events/${m[1]}`) ? 'canceled' : 'active', cancellation: { canceler_type: 'invitee' } } });
    return json({ message: 'Not found' }, 404);
  });
  process.env.CALENDLY_TOKEN = 'test-token';
  t.after(() => { delete process.env.CALENDLY_TOKEN; });

  const sent = [];
  const messages = new Map();
  const channel = (key) => ({
    send: async (msg) => {
      const id = `m${sent.length + 1}`;
      sent.push({ key, id, ...msg });
      const stored = { id, embeds: (msg.embeds ?? []).map((e) => e.toJSON()) };
      stored.edit = async ({ embeds }) => { stored.embeds = embeds.map((e) => e.toJSON()); };
      messages.set(id, stored);
      return { id };
    },
    messages: { fetch: async (id) => messages.get(id) },
  });
  const ctx = { config, layout, db: openDb(':memory:'), ids: { channel: () => '1' }, channel: async (key) => channel(key) };
  const book = (id, start, type = 'E1') => cal.events.push({
    uri: `${CALENDLY}/scheduled_events/${id}`, event_type: `${CALENDLY}/event_types/${type}`, location: { join_url: 'https://meet.example.com/abc' },
    start_time: start, end_time: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(),
  });
  const posts = () => sent.filter((m) => m.key === 'interviews');
  return { ctx, cal, messages, book, posts };
}
const idOf = (key) => layout.people.find((p) => p.key === key).discordId;
const ping = (key) => `<@${idOf(key)}>`;

test('interviews end to end: Sunday sync, even assignment, cancellation and reassignment', async (t) => {
  // Monday 9-11 AM: Jordan and Morgan. Tuesday 1-2 PM: Riley. Config order is Riley,
  // Avery, Jordan, Morgan.
  const { ctx, cal, messages, book, posts } = harness(t, [...range(1, '9:00', '11:00', [2, 3]), ...range(2, '13:00', '14:00', [0])]);
  const sunday8pm = new Date('2026-11-02T04:00:00Z');

  // Sunday 8 PM: Calendly gets every weekday closed and next week's dates opened.
  await sync(ctx, sunday8pm);
  assert.equal(cal.patches.length, 1);
  const { eventType, body } = cal.patches[0];
  assert.equal(eventType, `${CALENDLY}/event_types/E1`);
  assert.equal(body.availability_rule.timezone, TZ);
  const rules = body.availability_rule.rules;
  assert.equal(rules.filter((r) => r.type === 'wday' && !r.intervals.length).length, 7);
  const dates = Object.fromEntries(rules.filter((r) => r.type === 'date').map((r) => [r.date, r.intervals]));
  assert.deepEqual(Object.keys(dates), ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08']);
  assert.deepEqual(dates['2026-11-02'], [{ from: '09:00', to: '11:00' }]);
  assert.deepEqual(dates['2026-11-03'], [{ from: '13:00', to: '14:00' }]);
  assert.equal(ctx.db.kv.get('interviews:week'), '2026-11-02');
  const [summary] = posts();
  assert.match(summary.embeds[0].toJSON().title, /Mon, Nov 2 – Sun, Nov 8/);
  assert.deepEqual(summary.allowedMentions, { parse: [] });

  // Bookings: Monday 9 and 10 AM (Pacific, after DST ended) and Tuesday 1 PM.
  book('A1', '2026-11-02T17:00:00Z');
  book('A2', '2026-11-02T18:00:00Z');
  book('A3', '2026-11-03T21:00:00Z');
  await poll(ctx, sunday8pm);
  const assigned = posts().slice(1);
  assert.deepEqual(assigned.map((m) => m.content), [
    `${ping('jordan')} you have an interview.`, // free with Morgan, tied, earlier in config
    `${ping('morgan')} you have an interview.`, // Jordan has one this week now
    `${ping('riley')} you have an interview.`, // the only one free
  ]);
  assert.deepEqual(assigned[0].allowedMentions, { users: [idOf('jordan')] });
  const fields = Object.fromEntries(assigned[0].embeds[0].toJSON().fields.map((f) => [f.name, f.value]));
  assert.match(fields.Applicant, /Applicant A1 <a1@example\.com>/);
  assert.equal(fields.Where, 'https://meet.example.com/abc');
  await poll(ctx, sunday8pm);
  assert.equal(posts().length, 4, 'a booking is posted once');

  // The applicant cancels A1: Jordan hears about it under the post.
  cal.canceled.add(`${CALENDLY}/scheduled_events/A1`);
  await poll(ctx, sunday8pm);
  const cancelled = posts().at(-1);
  assert.ok(cancelled.content.startsWith(`${ping('jordan')} ❌ Cancelled by the applicant`), cancelled.content);
  assert.equal(cancelled.reply.messageReference, assigned[0].id);
  assert.match(messages.get(assigned[0].id).embeds[0].title, /^Cancelled/);

  // Morgan drops Monday from the when2meet; a re-sync moves A2 to Jordan, who is free again.
  cal.slots = [...range(1, '9:00', '11:00', [2]), ...range(2, '13:00', '14:00', [0])];
  const { changed } = await sync(ctx, new Date('2026-11-02T05:00:00Z'));
  assert.deepEqual(changed.map((r) => r.event_uuid), ['A2']);
  const moved = posts().at(-2); // the week summary comes last
  assert.ok(moved.content.startsWith(`${ping('jordan')} 🔁 This one is yours now`), moved.content);
  assert.deepEqual(moved.allowedMentions.users, [idOf('jordan')], 'Morgan is named, not pinged');
  const interviewer = messages.get(assigned[1].id).embeds[0].fields.find((f) => f.name === 'Interviewer');
  assert.equal(interviewer.value, ping('jordan'));
  assert.equal(ctx.db.prepare('SELECT interviewer FROM interviews WHERE event_uuid = ?').get('A2').interviewer, 'jordan');
});

test('later-round bookings ping their person, whoever the when2meet has free', async (t) => {
  // Nobody is free at all, and the when2meet can't even be read.
  const { ctx, cal, messages, book, posts } = harness(t, []);
  cal.when2meetDown = true;
  rememberApplicant(ctx.db, { name: 'Applicant R1', role: 'Software Engineer Intern' });
  book('R1', '2026-11-09T17:00:00Z', 'R0'); // technical interview
  book('R2', '2026-11-10T17:30:00Z', 'R1'); // project review
  const now = new Date('2026-11-02T04:00:00Z');
  await poll(ctx, now);

  const [technical, review] = posts();
  assert.equal(technical.content, `${ping('morgan')} you have a 2nd round technical interview.`);
  assert.equal(review.content, `${ping('morgan')} you have a 2nd round project review.`);
  assert.deepEqual(technical.allowedMentions, { users: [idOf('morgan')] });
  const embed = technical.embeds[0].toJSON();
  assert.equal(embed.title, '2nd round technical interview: Applicant R1');
  assert.equal(embed.description, undefined, 'no "nobody marked this free" warning');
  assert.equal(embed.fields.find((f) => f.name === 'Role').value, 'Software Engineer Intern (Wellfound)');
  await poll(ctx, now);
  assert.equal(posts().length, 2, 'a booking is posted once');

  // A cancellation pings too.
  cal.canceled.add(`${CALENDLY}/scheduled_events/R1`);
  await poll(ctx, now);
  assert.ok(posts().at(-1).content.startsWith(`${ping('morgan')} ❌ Cancelled by the applicant`), posts().at(-1).content);
  assert.match(messages.get(technical.id).embeds[0].title, /^Cancelled/);
});

test('later rounds stay out of first-round load and the Sunday re-check', async (t) => {
  // Monday 9-11 AM: Jordan and Morgan, each with room for one more.
  const { ctx, cal, book, posts } = harness(t, range(1, '9:00', '11:00', [2, 3]));
  const sunday8pm = new Date('2026-11-02T04:00:00Z');
  book('R1', '2026-11-02T17:00:00Z', 'R0');
  book('R2', '2026-11-02T18:00:00Z', 'R1');
  await poll(ctx, sunday8pm);
  book('A1', '2026-11-02T17:30:00Z');
  book('A2', '2026-11-02T18:30:00Z');
  await poll(ctx, sunday8pm);
  assert.deepEqual(posts().slice(2).map((m) => m.content.split(' ')[0]), [ping('jordan'), ping('morgan')],
    'two later rounds do not cost Morgan a first-round turn');

  // Morgan clears the week: only the first-round interview moves.
  cal.slots = range(1, '9:00', '11:00', [2]);
  const { changed } = await sync(ctx, new Date('2026-11-02T05:00:00Z'));
  assert.deepEqual(changed.map((r) => r.event_uuid), ['A2']);
  const stored = (id) => ({ ...ctx.db.prepare('SELECT interviewer, round FROM interviews WHERE event_uuid = ?').get(id) });
  assert.deepEqual(stored('R1'), { interviewer: 'morgan', round: '2nd round technical interview' });
  assert.equal(stored('A1').round, null);
  const summary = posts().at(-1).embeds[0].toJSON();
  assert.match(summary.fields[0].value, /Morgan Hale: 0 h free, 0 booked/);
});

test('a later-round event missing from Calendly warns once and first-round bookings carry on', async (t) => {
  const { ctx, book, posts } = harness(t, range(1, '9:00', '10:00', [3]));
  const warnings = [];
  const channel = ctx.channel;
  ctx.channel = async (key) => (key === 'bot-logs' ? { send: async (m) => warnings.push(m.content) } : channel(key));
  ctx.config = { ...config, interviews: { ...config.interviews, laterRounds: [{ eventName: 'No such event', label: 'x', person: 'morgan' }] } };
  book('A1', '2026-11-02T17:00:00Z');
  await sync(ctx, new Date('2026-11-02T04:00:00Z'));
  await sync(ctx, new Date('2026-11-02T04:10:00Z'));
  await poll(ctx, new Date('2026-11-02T04:10:00Z'));
  assert.equal(warnings.filter((w) => w.includes('No such event')).length, 1);
  assert.equal(posts().filter((m) => m.content?.endsWith('you have an interview.')).length, 1);
  // The module caches event types, so put the real ones back for the tests after this.
  ctx.config = config;
  await sync(ctx, new Date('2026-11-02T04:20:00Z'));
});

test('a booking nobody marked free still goes to someone, with a warning', async (t) => {
  const { ctx, book, posts } = harness(t, range(1, '9:00', '10:00', [3]));
  book('B1', '2026-11-04T23:00:00Z'); // Wednesday 3 PM: nobody
  await poll(ctx, new Date('2026-11-02T04:00:00Z'));
  const [post] = posts();
  assert.equal(post.content, `${ping('riley')} you have an interview.`);
  assert.match(post.embeds[0].toJSON().description, /Nobody marked this time free/);
});

test("a track lead gets their track's applicants whenever free; the rest are spread evenly", async (t) => {
  // Monday 9-11 AM: Avery, Jordan and Morgan. Tuesday 1-2 PM: Riley only.
  const { ctx, book, posts } = harness(t, [...range(1, '9:00', '11:00', [1, 2, 3]), ...range(2, '13:00', '14:00', [0])]);
  for (const id of ['T0', 'T1', 'T2']) rememberApplicant(ctx.db, { name: `Applicant ${id}`, role: 'Data Science Intern' });
  book('T0', '2026-11-02T17:00:00Z'); // Mon 9:00, DS
  book('T1', '2026-11-02T17:30:00Z'); // Mon 9:30, DS: Avery again, though she has the most
  book('U1', '2026-11-02T18:00:00Z'); // Mon 10:00, not on Wellfound: least-loaded free person
  book('T2', '2026-11-03T21:00:00Z'); // Tue 1:00, DS but Avery isn't free: whoever is
  await poll(ctx, new Date('2026-11-02T04:00:00Z'));
  assert.deepEqual(posts().map((m) => m.content.split(' ')[0]), [ping('avery'), ping('avery'), ping('jordan'), ping('riley')]);
  const role = posts()[0].embeds[0].toJSON().fields.find((f) => f.name === 'Role');
  assert.equal(role.value, 'Data Science Intern (Wellfound)');
  assert.equal(posts()[2].embeds[0].toJSON().fields.find((f) => f.name === 'Role'), undefined);
  assert.equal(ctx.db.prepare('SELECT role FROM interviews WHERE event_uuid = ?').get('T1').role, 'Data Science Intern');
});

test('a fixed date goes to its person without a warning, and the Sunday re-check leaves it', async (t) => {
  // Tuesday Oct 27 is fixed to Jordan in config; only Morgan marked 9 AM free.
  assert.deepEqual(config.interviews.fixed, [{ date: '2026-10-27', person: 'jordan' }]);
  const { ctx, book, posts } = harness(t, range(2, '9:00', '10:00', [3]));
  book('F1', '2026-10-27T16:00:00Z'); // Tue Oct 27 9:00 PDT
  const monday = new Date('2026-10-27T00:00:00Z'); // Mon Oct 26, 5 PM Pacific
  await poll(ctx, monday);
  const [post] = posts();
  assert.equal(post.content, `${ping('jordan')} you have an interview.`);
  assert.equal(post.embeds[0].toJSON().description, undefined, 'no "nobody free" warning');
  const { changed } = await sync(ctx, monday);
  assert.deepEqual(changed, []);
  assert.equal(ctx.db.prepare('SELECT interviewer FROM interviews WHERE event_uuid = ?').get('F1').interviewer, 'jordan');
});

test('the interviewer is pinged under the booking an hour before, once', async (t) => {
  // Monday 9-11 AM: only Jordan is free, so she gets every booking.
  const { ctx, book, posts } = harness(t, range(1, '9:00', '11:00', [2]));
  book('A1', '2026-11-02T17:00:00Z'); // Mon 9:00 AM Pacific
  book('A2', '2026-11-02T18:00:00Z'); // 10:00, then cancelled
  book('A3', '2026-11-02T18:30:00Z'); // 10:30, handed over late
  await poll(ctx, new Date('2026-11-02T04:00:00Z'));
  const [a1, , a3] = posts();
  // They were booked on Sunday evening (the database stamps its own clock, so set it here).
  ctx.db.prepare("UPDATE interviews SET assigned_at = '2026-11-02 04:00:00'").run();
  ctx.db.prepare("UPDATE interviews SET status = 'canceled' WHERE event_uuid = 'A2'").run();
  const at = (iso) => remindSoon(ctx, new Date(iso));

  await at('2026-11-02T15:59:00Z'); // 7:59 AM
  assert.equal(posts().length, 3, 'nothing before the hour');
  await at('2026-11-02T16:00:00Z');
  await at('2026-11-02T16:01:00Z');
  assert.equal(posts().length, 4, 'once');
  const nine = Math.floor(Date.parse('2026-11-02T17:00:00Z') / 1000);
  const reminder = posts().at(-1);
  assert.equal(reminder.content, `${ping('jordan')} ⏰ Your interview with **Applicant A1** starts <t:${nine}:R> (<t:${nine}:t>).`);
  assert.equal(reminder.reply.messageReference, a1.id);
  assert.deepEqual(reminder.allowedMentions, { users: [idOf('jordan')], repliedUser: false });

  // A2 was cancelled; A3 went to Morgan 15 minutes into its hour, and that handover pinged him.
  ctx.db.prepare("UPDATE interviews SET interviewer = 'morgan', assigned_at = '2026-11-02 17:45:00' WHERE event_uuid = 'A3'").run();
  await at('2026-11-02T17:00:00Z');
  await at('2026-11-02T17:50:00Z');
  assert.equal(posts().length, 4, 'no ping for a cancelled or freshly handed-over interview');

  // Handed over before its hour: the new interviewer gets the ping.
  ctx.db.prepare("UPDATE interviews SET assigned_at = '2026-11-02 17:00:00' WHERE event_uuid = 'A3'").run();
  await at('2026-11-02T17:55:00Z');
  assert.equal(posts().length, 5);
  assert.ok(posts().at(-1).content.startsWith(`${ping('morgan')} ⏰ Your interview with **Applicant A3**`), posts().at(-1).content);
  assert.equal(posts().at(-1).reply.messageReference, a3.id);
});

test('a later round is named in its reminder', async (t) => {
  const { ctx, book, posts } = harness(t, []);
  book('R1', '2026-11-30T18:00:00Z', 'R0'); // the 2nd-round technical interview
  await poll(ctx, new Date('2026-11-29T18:00:00Z'));
  ctx.db.prepare("UPDATE interviews SET assigned_at = '2026-11-29 18:00:00'").run();
  await remindSoon(ctx, new Date('2026-11-30T17:00:00Z'));
  assert.match(posts().at(-1).content, new RegExp(`^${ping('morgan')} ⏰ Your 2nd round technical interview with \\*\\*Applicant R1\\*\\*`));
});

test("rescheduling from Oct 28: the real bookings, against the when2meet's hours", () => {
  // The interviewers' free time around those bookings on the live when2meet (Oct 26).
  const grid = parseWhen2meet(page(config.interviews.interviewers.map((i) => i.when2meet), [
    ...range(2, '8:15', '12:00', [1]), ...range(2, '9:00', '11:00', [3]), // Tuesday
    ...range(3, '18:00', '22:00', [0]), // Wednesday evening only
    ...range(4, '8:15', '12:00', [1, 3]), // Thursday morning
    ...range(5, '8:00', '12:00', [2]), // Friday morning
    ...range(1, '8:15', '12:00', [1]), ...range(1, '8:30', '16:00', [2]), // Monday
  ]));
  const free = freeSlots(grid, config.interviews.interviewers);
  const booking = (name, start) => ({
    uri: `${CALENDLY}/scheduled_events/${name.split(' ')[0]}`, invitee: { name, email: `${name.split(' ')[0].toLowerCase()}@example.com` },
    start_time: start, end_time: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(),
  });
  const events = [
    booking('Evan Stone', '2026-10-27T16:00:00Z'), booking('Sage', '2026-10-27T18:30:00Z'),
    booking('Dana Brooks', '2026-10-28T23:00:00Z'), booking('Quinn Taylor', '2026-10-29T16:00:00Z'),
    booking('Harper Lane', '2026-10-29T21:00:00Z'), booking('Reese Cole', '2026-10-30T19:00:00Z'),
    booking('Drew S Grant', '2026-10-30T21:30:00Z'), booking('Rowan Hart', '2026-11-06T20:00:00Z'),
    booking('Blake Moss', '2026-11-09T19:00:00Z'),
  ];
  const plan = reschedulePlan(events, free, { from: '2026-10-28', keep: ['rowan hart'], fixed: config.interviews.fixed, timezone: TZ });
  assert.deepEqual(plan.map((p) => [p.event.invitee.name, p.action, p.why]), [
    ['Dana Brooks', 'cancel', 'nobody free'],
    ['Quinn Taylor', 'keep', 'free: avery, morgan'],
    ['Harper Lane', 'cancel', 'nobody free'],
    ['Reese Cole', 'cancel', 'nobody free'],
    ['Drew S Grant', 'cancel', 'nobody free'],
    ['Rowan Hart', 'keep', 'kept by request'],
    ['Blake Moss', 'keep', 'free: avery, jordan'],
  ]);
  const fromTuesday = reschedulePlan(events, free, { from: '2026-10-27', fixed: config.interviews.fixed, timezone: TZ });
  assert.deepEqual(fromTuesday.slice(0, 2).map((p) => p.why), ['fixed date', 'fixed date']);
  assert.equal(fromTuesday.find((p) => p.event.invitee.name === 'Rowan Hart').action, 'cancel', 'only --keep spares a booking nobody covers');
});
