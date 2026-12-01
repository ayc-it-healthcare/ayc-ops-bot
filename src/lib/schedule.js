// Calendar math on plain 'YYYY-MM-DD' strings, so timezones only matter when deciding what
// "today" is (todayIn). All arithmetic happens in UTC.

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const toStr = (d) => d.toISOString().slice(0, 10);

export const addDays = (s, n) => {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toStr(d);
};
export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86_400_000);
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function todayIn(timezone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function hourIn(timezone, now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now));
}

// How far `timezone`'s wall clock is ahead of UTC at `ms`, in ms (negative in the Americas).
function offsetAt(timezone, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

// The moment it's `time` ('HH:MM') on `date` in `timezone`. The second pass picks up the other
// offset on the days the clocks change.
export function instantIn(timezone, date, time) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const first = wall - offsetAt(timezone, wall);
  return new Date(wall - offsetAt(timezone, first));
}

// "13:30" → "1:30 PM"
export function clock(text) {
  const [h, m] = text.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

// The pay period containing `date`: { start, end, payday }.
export function periodFor(date, cfg) {
  let start;
  let end;
  if (cfg.frequency === 'weekly' || cfg.frequency === 'biweekly') {
    const len = cfg.frequency === 'weekly' ? 7 : 14;
    const k = Math.floor(daysBetween(cfg.anchorPeriodStart, date) / len);
    start = addDays(cfg.anchorPeriodStart, k * len);
    end = addDays(start, len - 1);
  } else {
    const [y, m, d] = date.split('-').map(Number);
    if (cfg.frequency === 'semimonthly') {
      [start, end] = d <= 15 ? [ymd(y, m, 1), ymd(y, m, 15)] : [ymd(y, m, 16), ymd(y, m, lastDayOfMonth(y, m))];
    } else if (cfg.frequency === 'monthly') {
      [start, end] = [ymd(y, m, 1), ymd(y, m, lastDayOfMonth(y, m))];
    } else {
      throw new Error(`Unknown pay frequency "${cfg.frequency}"`);
    }
  }
  return { start, end, payday: addDays(end, cfg.paydayOffsetDays) };
}

export const previousPeriod = (period, cfg) => periodFor(addDays(period.start, -1), cfg);
export const nextPeriod = (period, cfg) => periodFor(addDays(period.end, 1), cfg);

// The period whose payday falls on `date`, if any.
export function periodPaidOn(date, cfg) {
  let p = periodFor(addDays(date, -cfg.paydayOffsetDays), cfg);
  // Semimonthly/monthly periods vary in length, so check the neighbours too.
  for (const candidate of [p, previousPeriod(p, cfg), nextPeriod(p, cfg)]) {
    if (candidate.payday === date) return candidate;
  }
  return null;
}

// The next payroll Finance has to run: the earliest period whose payday hasn't passed.
export function nextPayroll(today, cfg) {
  let p = periodFor(today, cfg);
  for (let i = 0; i < 4; i++) {
    const prev = previousPeriod(p, cfg);
    if (prev.payday >= today) p = prev;
    else break;
  }
  return p;
}

export function upcomingPeriods(today, cfg, count = 3) {
  const out = [];
  let p = nextPayroll(today, cfg);
  while (out.length < count) {
    out.push(p);
    p = nextPeriod(p, cfg);
  }
  return out;
}

// Weekend deadlines move to Monday (federal holidays aren't adjusted).
export function businessDay(date) {
  const dow = toDate(date).getUTCDay();
  return dow === 6 ? addDays(date, 2) : dow === 0 ? addDays(date, 1) : date;
}

// Tax deadlines between `from` and `from + days`, sorted.
export function upcomingDeadlines(from, taxes, days = 60) {
  const until = addDays(from, days);
  const [y0] = from.split('-').map(Number);
  const out = [];
  for (let y = y0; y <= y0 + 1; y++) {
    for (const t of taxes.annual) out.push({ name: t.name, date: businessDay(ymd(y, t.month, t.day)) });
    for (let m = 1; m <= 12; m++) {
      for (const t of taxes.monthly) out.push({ name: t.name, date: businessDay(ymd(y, m, t.day)) });
    }
  }
  return out
    .filter((d) => d.date >= from && d.date <= until)
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export const formatDate = (s) => toDate(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const formatRange = (p) => `${formatDate(p.start)} – ${formatDate(p.end)}`;
