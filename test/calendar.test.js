import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as layout from '../config/server.config.js';
import * as botConfig from '../config/bot.config.js';
import { dueReminders, meetingsStartingSoon, occurrences, upcoming, validateCalendar } from '../src/lib/calendar.js';
import { dailyCheck, meetingCheck, reminderText } from '../src/modules/calendar.js';
import { openDb } from '../src/lib/db.js';

const TZ = 'America/Los_Angeles';
const unix = (iso) => Math.floor(Date.parse(iso) / 1000);

const chanKeys = new Set(layout.categories.flatMap((c) => c.channels.map((ch) => ch.key)));
const roleKeys = new Set(layout.roles.map((r) => r.key));
const item = (schedule) => ({ key: 'x', name: 'X', channel: 'general', ...schedule });

test('weekly items keep their weekday', () => {
  assert.deepEqual(occurrences(item({ every: 'week', weekday: 1 }), '2026-10-17', '2026-11-02'), ['2026-10-19', '2026-10-26', '2026-11-02']);
  assert.deepEqual(occurrences(item({ every: 'week', weekday: 6 }), '2026-10-17', '2026-10-23'), ['2026-10-17'], 'a Saturday item stays on Saturday');
});

test('monthly and quarterly dates move off weekends, even across the range edge', () => {
  // Nov 1 2026 is a Sunday.
  assert.deepEqual(occurrences(item({ every: 'month', day: 1 }), '2026-10-01', '2026-12-31'), ['2026-10-01', '2026-11-02', '2026-12-01']);
  // Oct 31 2026 is a Saturday, so it lands on Monday Nov 2, inside a range that starts Nov 1.
  assert.deepEqual(occurrences(item({ every: 'month', day: 31 }), '2026-11-01', '2026-11-05'), ['2026-11-02']);
  assert.deepEqual(occurrences(item({ every: 'month', day: 31 }), '2026-04-01', '2026-04-30'), ['2026-04-30'], 'day 31 means the last day');
  assert.deepEqual(occurrences(item({ every: 'quarter', day: 1 }), '2026-10-01', '2027-10-01'), ['2026-10-01', '2027-01-01', '2027-04-01', '2027-07-01', '2027-10-01']);
});

test('yearly, every-n-years and one-off dates', () => {
  assert.deepEqual(occurrences(item({ every: 'year', month: 3, day: 15 }), '2026-01-01', '2028-12-31'), ['2026-03-16', '2027-03-15', '2028-03-15']);
  // Sep 30 2028 is a Saturday.
  assert.deepEqual(occurrences(item({ every: 'years', n: 2, from: '2028-09-30' }), '2026-01-01', '2031-01-01'), ['2028-10-02', '2030-09-30']);
  assert.deepEqual(occurrences(item({ on: '2026-12-21' }), '2026-12-01', '2026-12-31'), ['2026-12-21']);
  assert.deepEqual(occurrences(item({ on: '2026-12-21' }), '2026-12-22', '2027-12-31'), []);
});

test('reminders fire on the day and at each lead time, nowhere else', () => {
  const items = [
    item({ key: 'meet', every: 'week', weekday: 1 }),
    item({ key: 'file', on: '2026-12-21', remindDaysBefore: [30, 14, 3] }),
  ];
  const keys = (today) => dueReminders(items, today).map((r) => `${r.item.key}:${r.daysLeft}`);
  assert.deepEqual(keys('2026-10-19'), ['meet:0'], 'Monday');
  assert.deepEqual(keys('2026-10-20'), []);
  assert.deepEqual(keys('2026-11-21'), ['file:30']);
  assert.deepEqual(keys('2026-12-07'), ['meet:0', 'file:14']);
  assert.deepEqual(keys('2026-12-21'), ['meet:0'], 'no "0" in the lead list, so no same-day post');
});

test('the starter calendar is valid and hits the plan\'s key dates', () => {
  assert.deepEqual(validateCalendar(botConfig.calendar, chanKeys, roleKeys), []);
  const on = (key, today) => dueReminders(botConfig.calendar.items.filter((i) => i.key === key), today).map((r) => r.daysLeft);
  assert.deepEqual(on('llc-12-initial', '2026-11-21'), [30]);
  assert.deepEqual(on('ca-first-annual-tax', '2027-01-12'), [3]);
  assert.deepEqual(on('ca-annual-tax', '2027-03-16'), [30]);
  assert.deepEqual(on('apple-enrollment', '2026-10-19'), [0]);
  const soon = upcoming(botConfig.calendar.items, '2026-12-01', 60).map((r) => r.item.key);
  assert.ok(soon.includes('llc-12-initial') && soon.includes('ca-first-annual-tax') && soon.includes('hipaa-annual'));
  for (const i of botConfig.calendar.items) {
    for (const [, key] of (i.note ?? '').matchAll(/\{#([a-z0-9-]+)\}/g)) assert.ok(chanKeys.has(key), `${i.key} note: {#${key}}`);
  }
});

test('calendar validation catches bad items', () => {
  const bad = {
    reminderHour: 25,
    items: [
      item({ key: 'a', every: 'week' }),
      item({ key: 'a', on: '2026-1-1', every: 'month', day: 1 }),
      item({ key: 'b', every: 'month', day: 1, channel: 'nope', role: 'nobody' }),
      item({ key: 'c', every: 'fortnight' }),
      item({ key: 'd', on: '2026-12-01', remindDaysBefore: [-1] }),
      item({ key: 'e', every: 'week', weekday: 5, time: '9:00' }),
      item({ key: 'f', every: 'week', weekday: 5, time: '18:00', until: '17:00' }),
    ],
  };
  const text = validateCalendar(bad, chanKeys, roleKeys).join('\n');
  for (const want of [
    'reminderHour', 'pingMinutesBefore', 'weekday', 'duplicate key', 'exactly one', 'unknown channel "nope"', 'unknown role "nobody"',
    'every must be', 'remindDaysBefore', '(e): time must be HH:MM', '(f): until must be HH:MM, after time',
  ]) {
    assert.ok(text.includes(want), `expected a problem mentioning ${want}`);
  }
});

test('reminder wording', () => {
  assert.equal(reminderText({ item: { name: 'Leadership meeting' }, date: '2026-10-19', daysLeft: 0 }), '📅 Today: **Leadership meeting**');
  assert.equal(
    reminderText({ item: { name: 'File LLC-12', note: 'Check the date.' }, date: '2026-12-21', daysLeft: 3 }),
    '⏰ **File LLC-12** is due **Mon, Dec 21** (in 3 days).\nCheck the date.',
  );
});

test('daily check posts each reminder once, tagging the role, with channel links', async () => {
  const sent = [];
  const ctx = {
    db: openDb(':memory:'),
    config: { ...botConfig, calendar: { reminderHour: 9, items: [item({ key: 'meet', every: 'week', weekday: 1, role: 'leadership', note: 'See {#handoff-log}.' })] } },
    ids: { role: () => '111', channel: () => '222' },
    channel: async () => ({ send: async (m) => { sent.push(m); } }),
    render: (t) => t.replace('{#handoff-log}', '<#222>'),
  };
  await dailyCheck(ctx, '2026-10-19');
  await dailyCheck(ctx, '2026-10-19'); // a restart the same day
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, '<@&111> 📅 Today: **X**\nSee <#222>.');
  assert.deepEqual(sent[0].allowedMentions, { roles: ['111'] });
});

test('department meetings come up in the hour before they start, and not after', () => {
  const soon = (iso) => meetingsStartingSoon(botConfig.calendar.items, new Date(iso), TZ, 60);
  const keys = (iso) => soon(iso).map((m) => m.item.key);
  // Friday Nov 20 2026 (PST): Healthcare at 9 AM is 17:00Z; Data Science 6-7 PM is 02:00-03:00Z Saturday.
  assert.deepEqual(keys('2026-11-20T15:59:00Z'), []);
  assert.deepEqual(keys('2026-11-20T16:00:00Z'), ['healthcare-weekly']);
  assert.deepEqual(keys('2026-11-20T16:59:00Z'), ['healthcare-weekly']);
  assert.deepEqual(keys('2026-11-20T17:00:00Z'), [], 'under way: no ping');
  assert.deepEqual(keys('2026-11-21T00:59:00Z'), []);
  const [ds] = soon('2026-11-21T01:00:00Z');
  assert.equal(ds.item.key, 'datasci-weekly');
  assert.equal(ds.start.toISOString(), '2026-11-21T02:00:00.000Z');
  assert.equal(ds.end.toISOString(), '2026-11-21T03:00:00.000Z');
  assert.deepEqual(keys('2026-11-19T16:30:00Z'), [], 'nothing on a Thursday: untimed meetings never ping');
  assert.deepEqual(keys('2026-10-30T15:00:00Z'), ['healthcare-weekly'], 'PDT: 9 AM is 16:00Z');
  // The ping replaces the 9 AM "Today" post for meetings with a time.
  assert.deepEqual(dueReminders(botConfig.calendar.items, '2026-11-20').map((r) => r.item.key), []);
});

test('the meeting check tags the department once, with Discord timestamps', async () => {
  const sent = [];
  const ctx = {
    db: openDb(':memory:'),
    config: botConfig,
    ids: { role: (k) => ({ research: '333', datasci: '444' })[k], channel: () => '222' },
    channel: async (key) => ({ send: async (m) => { sent.push({ key, ...m }); } }),
    render: (t) => t,
  };
  await meetingCheck(ctx, new Date('2026-11-20T16:00:00Z'));
  await meetingCheck(ctx, new Date('2026-11-20T16:01:00Z')); // the next minute
  assert.equal(sent.length, 1);
  const nine = unix('2026-11-20T17:00:00Z');
  assert.equal(sent[0].key, 'research-general');
  assert.equal(sent[0].content, `<@&333> ⏰ **Healthcare department meeting** starts <t:${nine}:R>, at <t:${nine}:t>.`);
  assert.deepEqual(sent[0].allowedMentions, { roles: ['333'] });

  await meetingCheck(ctx, new Date('2026-11-21T01:30:00Z')); // a restart half an hour before still pings
  const six = unix('2026-11-21T02:00:00Z');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].key, 'ds-general');
  assert.equal(sent[1].content, `<@&444> ⏰ **Data Science department meeting** starts <t:${six}:R>, at <t:${six}:t>–<t:${six + 3600}:t>.`);
});
