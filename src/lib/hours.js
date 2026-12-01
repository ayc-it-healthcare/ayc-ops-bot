// Date math and formatting for the weekly hours check-in (src/modules/hours.js). Weeks run Monday
// to Sunday and are named by their Monday, 'YYYY-MM-DD', in the bot's timezone.
import { mondayOf } from './interviews.js';
import { addDays, formatRange, instantIn } from './schedule.js';

const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
// Position in a Monday-first week: Monday 0 … Sunday 6.
const dayIndex = (weekday) => (weekday + 6) % 7;

export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const weekOf = (date) => mondayOf(date);

// The week people are asked about on `today`: from the prompt day on, the current week; before
// it, the week before (still the one they were last asked about).
export function promptWeek(today, cfg) {
  const monday = mondayOf(today);
  return dayIndex(weekdayOf(today)) >= dayIndex(cfg.promptWeekday) ? monday : addDays(monday, -7);
}

// When a week's DMs go out and when HR gets the follow-up.
export function moments(week, cfg, timezone) {
  const day = addDays(week, dayIndex(cfg.promptWeekday));
  return {
    promptAt: instantIn(timezone, day, cfg.time),
    hrAt: instantIn(timezone, addDays(day, cfg.hrAfterDays), cfg.time),
  };
}

export const weekRange = (week) => formatRange({ start: week, end: addDays(week, 6) });

// "7.5" → 7.5. Quarter hours and the like are fine; anything else (or over `max`) is null.
export function parseHours(raw, max) {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text);
  return n <= max ? n : null;
}

export const fmtHours = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

// A CSV cell, quoted when needed. A leading = + - @ is quoted too, so a spreadsheet doesn't run it
// as a formula.
export function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');

// Lines joined for an embed field (1024 characters), ending in "…and N more" when they don't fit.
export function fieldList(lines, empty = '—', limit = 1024) {
  if (!lines.length) return empty;
  const out = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const more = `…and ${lines.length - i} more`;
    const line = lines[i];
    if (used + line.length + 1 + (i < lines.length - 1 ? more.length + 1 : 0) > limit) {
      out.push(more);
      break;
    }
    out.push(line);
    used += line.length + 1;
  }
  return out.join('\n');
}
