// The company calendar (config/bot.config.js > calendar): which items fall on which dates, and
// which reminders are due today. Plain 'YYYY-MM-DD' strings throughout, like schedule.js.
import { addDays, businessDay, daysBetween, instantIn, todayIn } from './schedule.js';

const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
// Day 31 in a 30-day month means the month's last day.
const dayIn = (y, m, d) => ymd(y, m, Math.min(d, lastDayOfMonth(y, m)));
const weekdayOf = (s) => new Date(`${s}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const yearOf = (s) => Number(s.slice(0, 4));

const QUARTER_MONTHS = [1, 4, 7, 10];
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

// Every date `item` falls on between `from` and `to`, inclusive, sorted. Weekly items keep their
// weekday; every other kind moves off weekends to Monday, like the tax deadlines.
export function occurrences(item, from, to) {
  if (item.every === 'week') {
    const out = [];
    for (let d = addDays(from, (item.weekday - weekdayOf(from) + 7) % 7); d <= to; d = addDays(d, 7)) out.push(d);
    return out;
  }
  const nominal = [];
  if (item.on) {
    nominal.push(item.on);
  } else if (item.every === 'years') {
    const [fy, fm, fd] = item.from.split('-').map(Number);
    for (let y = fy; y <= yearOf(to) + 1; y += item.n) nominal.push(dayIn(y, fm, fd));
  } else {
    // One year either side, so a date shifted across the range edge is still found.
    for (let y = yearOf(from) - 1; y <= yearOf(to) + 1; y++) {
      if (item.every === 'year') nominal.push(dayIn(y, item.month, item.day));
      else for (const m of item.every === 'quarter' ? QUARTER_MONTHS : ALL_MONTHS) nominal.push(dayIn(y, m, item.day));
    }
  }
  return [...new Set(nominal.map(businessDay))].filter((d) => d >= from && d <= to).sort();
}

// A meeting with a time gets the ping before it instead of the morning post on the day.
const leadDays = (item) => item.remindDaysBefore ?? (item.time ? [] : [0]);

// Reminders to post today: one per item, date and lead time listed in remindDaysBefore.
export function dueReminders(items, today) {
  const out = [];
  for (const item of items) {
    const leads = leadDays(item);
    if (!leads.length) continue;
    for (const date of occurrences(item, today, addDays(today, Math.max(...leads)))) {
      const daysLeft = daysBetween(today, date);
      if (leads.includes(daysLeft)) out.push({ item, date, daysLeft });
    }
  }
  return out;
}

// Everything on the calendar in the next `days` days, soonest first.
export function upcoming(items, today, days) {
  return items
    .flatMap((item) => occurrences(item, today, addDays(today, days)).map((date) => ({ item, date })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.item.name.localeCompare(b.item.name));
}

// Meetings with a `time` that start within `minutes` of `now`: { item, date, start, end }. A
// meeting already under way isn't included, so a bot that comes back late stays quiet.
export function meetingsStartingSoon(items, now, timezone, minutes) {
  const today = todayIn(timezone, now);
  return items.filter((item) => item.time).flatMap((item) => occurrences(item, today, addDays(today, 1)).map((date) => ({
    item, date, start: instantIn(timezone, date, item.time), end: item.until ? instantIn(timezone, date, item.until) : null,
  }))).filter(({ start }) => start - minutes * 60_000 <= now && now < start);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const between = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

// Problems with config.calendar, checked against the layout's channel and role keys.
export function validateCalendar(calendar, chanKeys, roleKeys) {
  const problems = [];
  const seen = new Set();
  if (!between(calendar.reminderHour, 0, 23)) problems.push('calendar.reminderHour must be 0-23');
  if (!between(calendar.pingMinutesBefore, 1, 1440)) problems.push('calendar.pingMinutesBefore must be 1-1440');
  for (const [i, item] of calendar.items.entries()) {
    const where = `calendar.items[${i}]${item.key ? ` (${item.key})` : ''}`;
    if (!item.key || !item.name) problems.push(`${where}: needs a key and a name`);
    if (seen.has(item.key)) problems.push(`${where}: duplicate key`);
    seen.add(item.key);
    if (!chanKeys.has(item.channel)) problems.push(`${where}: unknown channel "${item.channel}"`);
    if (item.role && !roleKeys.has(item.role)) problems.push(`${where}: unknown role "${item.role}"`);
    const leads = leadDays(item);
    if (!Array.isArray(leads) || (!leads.length && !item.time) || !leads.every((n) => between(n, 0, 365))) {
      problems.push(`${where}: remindDaysBefore must be a list of whole days, 0-365`);
    }
    if (item.time !== undefined && !TIME.test(item.time)) problems.push(`${where}: time must be HH:MM, 24-hour`);
    if (item.until !== undefined) {
      if (!item.time) problems.push(`${where}: until needs a time`);
      else if (!TIME.test(item.until) || item.until <= item.time) problems.push(`${where}: until must be HH:MM, after time`);
    }
    if (Boolean(item.on) === Boolean(item.every)) {
      problems.push(`${where}: set exactly one of "on" or "every"`);
    } else if (item.on) {
      if (!DATE.test(item.on)) problems.push(`${where}: "on" must be YYYY-MM-DD`);
    } else if (item.every === 'week') {
      if (!between(item.weekday, 0, 6)) problems.push(`${where}: weekday must be 0 (Sunday) to 6 (Saturday)`);
    } else if (item.every === 'month' || item.every === 'quarter') {
      if (!between(item.day, 1, 31)) problems.push(`${where}: day must be 1-31`);
    } else if (item.every === 'year') {
      if (!between(item.month, 1, 12) || !between(item.day, 1, 31)) problems.push(`${where}: needs month 1-12 and day 1-31`);
    } else if (item.every === 'years') {
      if (!between(item.n, 1, 10) || !DATE.test(item.from ?? '')) problems.push(`${where}: needs n (1-10) and from (YYYY-MM-DD)`);
    } else {
      problems.push(`${where}: every must be week, month, quarter, year or years`);
    }
  }
  return problems;
}
