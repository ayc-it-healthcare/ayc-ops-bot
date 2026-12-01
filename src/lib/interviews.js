// Interview scheduling math: which times to open on Calendly from the when2meet, and who takes
// each booking. Times are wall-clock minutes from midnight in config.timezone.
import { addDays, hourIn, todayIn } from './schedule.js';
import { SLOT_MINUTES } from './when2meet.js';

export { clock } from './schedule.js';

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const mondayOf = (date) => addDays(date, -((weekdayOf(date) + 6) % 7));
const hhmm = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

// The Monday of the week the Sunday run opens on Calendly: tomorrow once it's Sunday at
// syncHour, otherwise this week's Monday, so a catch-up midweek covers the rest of this week.
export function targetWeek(now, timezone, syncHour) {
  const today = todayIn(timezone, now);
  if (weekdayOf(today) === 0 && hourIn(timezone, now) >= syncHour) return addDays(today, 1);
  return mondayOf(today);
}

export function wallTime(iso, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, weekday: weekdayOf(date), minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

// person key → Set of "weekday:minute" slots they marked free on the when2meet.
export function freeSlots(grid, interviewers) {
  const personOf = new Map(interviewers.map((i) => [i.when2meet.toLowerCase(), i.person]));
  const out = new Map(interviewers.map((i) => [i.person, new Set()]));
  for (const s of grid.slots) {
    for (const name of s.free) {
      const person = personOf.get(name.toLowerCase());
      if (person) out.get(person).add(`${s.weekday}:${s.minute}`);
    }
  }
  return out;
}

// The interviewers free for every slot of [minute, minute + duration) on that weekday.
export function freeAt(free, weekday, minute, duration) {
  const needed = [];
  for (let m = minute - (minute % SLOT_MINUTES); m < minute + duration; m += SLOT_MINUTES) needed.push(`${weekday}:${m}`);
  return [...free].filter(([, slots]) => needed.every((k) => slots.has(k))).map(([person]) => person);
}

// Calendly "date" rules for the 7 days from `weekStart`. A start time is open only when one
// interviewer is free for the whole interview. Calendly joins intervals that touch, so an interval
// that would touch the one before starts a slot later: otherwise Calendly could offer a time that
// two people only cover between them.
export function dateRules(free, weekStart, duration) {
  return Array.from({ length: 7 }, (_, d) => {
    const date = addDays(weekStart, d);
    const weekday = weekdayOf(date);
    const intervals = [];
    let run = null;
    const close = () => {
      if (!run) return;
      const prev = intervals.at(-1);
      const from = prev ? Math.max(run.from, prev.to + SLOT_MINUTES) : run.from;
      if (from <= run.last) intervals.push({ from, to: run.last + duration });
      run = null;
    };
    for (let m = 0; m + duration <= 24 * 60; m += SLOT_MINUTES) {
      if (freeAt(free, weekday, m, duration).length) run = { from: run?.from ?? m, last: m };
      else close();
    }
    close();
    return { type: 'date', date, intervals: intervals.map((i) => ({ from: hhmm(i.from), to: hhmm(i.to) })) };
  });
}

// The whole rule set Calendly gets for a week: every weekday closed, and each date from `today`
// on opened by its own rule.
export function weekRules(free, weekStart, duration, today) {
  const dates = dateRules(free, weekStart, duration).filter((r) => r.date >= today);
  return { dates, rules: [...WEEKDAYS.map((wday) => ({ type: 'wday', wday, intervals: [] })), ...dates] };
}

// Which bookings from `from` on to cancel: those whose time no interviewer marked free, unless
// the date is `fixed` or the invitee's name or email is in `keep`. `events` carry `invitee`.
export function reschedulePlan(events, free, { from, keep = [], fixed = [], timezone }) {
  const kept = keep.map((k) => k.toLowerCase());
  return events.flatMap((event) => {
    const wall = wallTime(event.start_time, timezone);
    if (wall.date < from) return [];
    const duration = Math.round((new Date(event.end_time) - new Date(event.start_time)) / 60_000);
    const who = freeAt(free, wall.weekday, wall.minute, duration);
    const asked = [event.invitee?.name, event.invitee?.email].some((v) => v && kept.includes(v.toLowerCase()));
    const why = fixed.some((f) => f.date === wall.date) ? 'fixed date' : asked ? 'kept by request' : who.length ? `free: ${who.join(', ')}` : null;
    return [{ event, date: wall.date, action: why ? 'keep' : 'cancel', why: why ?? 'nobody free' }];
  });
}

// Fewest active interviews in the week starting `weekStart`, then fewest overall, then the one
// whose last assignment is oldest, then config order. `rows` carry `date` (local) and the
// interviews-table columns.
export function pickInterviewer(candidates, interviewers, rows, weekStart) {
  const order = interviewers.map((i) => i.person);
  const weekEnd = addDays(weekStart, 7);
  const rank = (person) => {
    const mine = rows.filter((r) => r.status === 'active' && r.interviewer === person);
    const latest = mine.reduce((max, r) => (r.assigned_at > max ? r.assigned_at : max), '');
    return [mine.filter((r) => r.date >= weekStart && r.date < weekEnd).length, mine.length, latest, order.indexOf(person)];
  };
  const before = (a, b) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  };
  return [...candidates].sort((a, b) => before(rank(a), rank(b)))[0] ?? null;
}
