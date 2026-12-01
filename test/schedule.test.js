import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as botConfig from '../config/bot.config.js';
import {
  businessDay, hourIn, instantIn, nextPayroll, periodFor, periodPaidOn, todayIn, upcomingDeadlines, upcomingPeriods,
} from '../src/lib/schedule.js';

const biweekly = { frequency: 'biweekly', anchorPeriodStart: '2026-10-05', paydayOffsetDays: 5 };

test('a Pacific wall-clock time on a date becomes the right moment, either side of DST', () => {
  const at = (date, time) => instantIn('America/Los_Angeles', date, time).toISOString();
  assert.equal(at('2026-11-20', '09:00'), '2026-11-20T17:00:00.000Z', 'PST');
  assert.equal(at('2026-10-30', '09:00'), '2026-10-30T16:00:00.000Z', 'PDT');
  assert.equal(at('2026-11-01', '09:00'), '2026-11-01T17:00:00.000Z', 'the day DST ends, after the change');
  assert.equal(at('2026-03-08', '18:00'), '2026-03-09T01:00:00.000Z', 'the day DST starts, after the change');
  assert.equal(at('2026-11-20', '18:00'), '2026-11-21T02:00:00.000Z', 'an evening is the next day in UTC');
});

test('biweekly periods from the anchor, including before it', () => {
  assert.deepEqual(periodFor('2026-10-06', biweekly), { start: '2026-10-05', end: '2026-10-18', payday: '2026-10-23' });
  assert.deepEqual(periodFor('2026-10-18', biweekly), { start: '2026-10-05', end: '2026-10-18', payday: '2026-10-23' });
  assert.deepEqual(periodFor('2026-10-19', biweekly), { start: '2026-10-19', end: '2026-11-01', payday: '2026-11-06' });
  assert.deepEqual(periodFor('2026-10-04', biweekly), { start: '2026-09-21', end: '2026-10-04', payday: '2026-10-09' });
});

test('weekly, semimonthly and monthly periods', () => {
  const weekly = { ...biweekly, frequency: 'weekly' };
  assert.deepEqual(periodFor('2026-10-14', weekly), { start: '2026-10-12', end: '2026-10-18', payday: '2026-10-23' });
  const semi = { frequency: 'semimonthly', paydayOffsetDays: 10 };
  assert.deepEqual(periodFor('2026-02-20', semi), { start: '2026-02-16', end: '2026-02-28', payday: '2026-03-10' });
  assert.deepEqual(periodFor('2026-02-15', semi), { start: '2026-02-01', end: '2026-02-15', payday: '2026-02-25' });
  const monthly = { frequency: 'monthly', paydayOffsetDays: 3 };
  assert.deepEqual(periodFor('2028-02-10', monthly), { start: '2028-02-01', end: '2028-02-29', payday: '2028-03-03' });
});

test('finding the period paid on a given day', () => {
  assert.equal(periodPaidOn('2026-10-23', biweekly).start, '2026-10-05');
  assert.equal(periodPaidOn('2026-10-22', biweekly), null);
  const semi = { frequency: 'semimonthly', paydayOffsetDays: 10 };
  assert.equal(periodPaidOn('2026-03-10', semi).start, '2026-02-16');
  assert.equal(periodPaidOn('2026-11-10', semi).start, '2026-10-16');
  assert.equal(periodPaidOn('2026-11-25', semi).start, '2026-11-01');
});

test('next payroll to run is the earliest unpaid period', () => {
  assert.equal(nextPayroll('2026-10-20', biweekly).start, '2026-10-05', 'period ended, payday not yet');
  assert.equal(nextPayroll('2026-10-23', biweekly).start, '2026-10-05', 'payday itself');
  assert.equal(nextPayroll('2026-10-24', biweekly).start, '2026-10-19');
  assert.deepEqual(upcomingPeriods('2026-10-24', biweekly, 2).map((p) => p.payday), ['2026-11-06', '2026-11-20']);
});

test('weekend deadlines move to Monday', () => {
  assert.equal(businessDay('2026-10-31'), '2026-11-02'); // Saturday
  assert.equal(businessDay('2027-01-31'), '2027-02-01'); // Sunday
  assert.equal(businessDay('2026-10-15'), '2026-10-15'); // Thursday
});

test('upcoming tax deadlines from the starter list', () => {
  const list = upcomingDeadlines('2026-10-06', botConfig.taxes, 45);
  assert.deepEqual(list.map((d) => d.date), ['2026-10-15', '2026-11-02', '2026-11-02', '2026-11-16']);
  assert.ok(list[1].name.includes('DE 9') || list[1].name.includes('941'));
  const january = upcomingDeadlines('2027-01-20', botConfig.taxes, 14).filter((d) => d.date === '2027-02-01');
  assert.equal(january.length, 5, 'W-2, 1099-NEC, 940, 941 Q4, DE 9 Q4');
});

test('today and hour in Pacific time', () => {
  const lateUtc = new Date('2026-10-07T05:30:00Z'); // 10:30 PM on Oct 6 in Los Angeles
  assert.equal(todayIn('America/Los_Angeles', lateUtc), '2026-10-06');
  assert.equal(hourIn('America/Los_Angeles', lateUtc), 22);
});
