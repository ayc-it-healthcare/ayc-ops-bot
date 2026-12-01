// One-off: cancel the first-round bookings from a date on whose time nobody marked free on the
// when2meet. Calendly emails each applicant the cancellation with interviews.rescheduleNote and
// the booking link. With --apply it first opens this week's when2meet hours on Calendly, so the
// link offers them. Talks to Calendly only, never Discord, so it's safe while the bot runs.
//   npm run interviews:reschedule -- --from 2026-10-28 [--keep "Rowan Hart"]... [--apply]
import { parseArgs } from 'node:util';
import * as config from '../../config/bot.config.js';
import * as calendly from '../lib/calendly.js';
import { freeSlots, reschedulePlan, targetWeek, weekRules } from '../lib/interviews.js';
import { todayIn } from '../lib/schedule.js';
import { fetchWhen2meet } from '../lib/when2meet.js';

const { values: args } = parseArgs({
  options: { from: { type: 'string' }, keep: { type: 'string', multiple: true, default: [] }, apply: { type: 'boolean', default: false } },
});
if (!/^\d{4}-\d{2}-\d{2}$/.test(args.from ?? '')) {
  console.error('Usage: npm run interviews:reschedule -- --from YYYY-MM-DD [--keep "Name or email"]... [--apply]');
  process.exit(1);
}
if (!process.env.CALENDLY_TOKEN) {
  console.error('Set CALENDLY_TOKEN in .env first.');
  process.exit(1);
}

const cfg = config.interviews;
const tz = config.timezone;
const now = new Date();
const user = await calendly.me();
const type = await calendly.findEventType(user.uri, cfg.eventName);
const free = freeSlots(await fetchWhen2meet(cfg.when2meetUrl), cfg.interviewers);
const events = await calendly.activeEvents(user.uri, [type.uri], now.toISOString());
for (const e of events) e.invitee = await calendly.invitee(calendly.uuidOf(e.uri));
const plan = reschedulePlan(events, free, { from: args.from, keep: args.keep, fixed: cfg.fixed, timezone: tz });

const when = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
console.log(`"${type.name}" (${type.scheduling_url})${type.active ? '' : ', TURNED OFF'}: bookings from ${args.from} on\n`);
for (const p of plan) {
  console.log(`  ${p.action === 'cancel' ? 'CANCEL' : 'keep  '}  ${when(p.event.start_time).padEnd(22)}  ${(p.event.invitee?.name ?? '?').padEnd(24)}  ${p.why}`);
}
const cancels = plan.filter((p) => p.action === 'cancel');
const note = cfg.rescheduleNote.replace('{link}', type.scheduling_url);
console.log(`\n${cancels.length} to cancel. Calendly will email each: "${note}"`);

if (!args.apply) {
  console.log('\nDry run: nothing changed. Add --apply to open the hours and cancel.');
} else if (!type.active) {
  console.error('\nNot applied: turn the event on in Calendly first, or the link in the email leads nowhere.');
  process.exit(1);
} else {
  const { rules } = weekRules(free, targetWeek(now, tz, cfg.syncHour), type.duration, todayIn(tz, now));
  await calendly.setAvailability(type.uri, tz, rules);
  console.log('\nOpened this week\'s when2meet hours on Calendly.');
  for (const p of cancels) {
    await calendly.cancelEvent(calendly.uuidOf(p.event.uri), note);
    console.log(`  cancelled ${p.event.invitee?.name ?? p.event.uri}`);
  }
}
