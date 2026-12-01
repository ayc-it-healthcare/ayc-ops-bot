// Runtime settings for AYC Bot. Channel and role names refer to keys in server.config.js.

export const timezone = process.env.TZ_NAME || 'America/Los_Angeles';

export const onboarding = {
  emailDomain: 'aycit.org',
  // Roles allowed to approve/deny new hires and run /offboard. Owner and Admin are always allowed.
  approverRoles: ['hr', 'leadership'],
  inviteDays: 7,
};

export const payroll = {
  // While false, the bot posts no pay schedule, timesheet or payday reminders, so employees never
  // see placeholder dates. Tax reminders to Finance still run. Flip to true once the values
  // below are confirmed.
  confirmed: false,
  // PLACEHOLDERS until Finance confirms. Supported: 'weekly' | 'biweekly' | 'semimonthly' | 'monthly'.
  // California requires at least two paydays a month for most non-exempt staff (weekly,
  // biweekly or semimonthly all satisfy that).
  frequency: 'biweekly',
  // Weekly/biweekly only: the first day of any one pay period (a Monday works well).
  anchorPeriodStart: '2026-10-05',
  // Payday = last day of the period + this many days.
  paydayOffsetDays: 5,
  // Reminder timing.
  reminderHour: 9, // local time, see `timezone`
  timesheetReminderDaysBefore: 2, // before the period ends
  runPayrollDaysBefore: 3, // before payday
  // Who can see /payroll status and /payroll export. Owner and Admin are always allowed.
  financeRoles: ['finance', 'leadership'],
  // Who is expected to submit timesheets.
  timesheetRoles: ['employee'],
};

// Weekly hours check-in (/hours). On promptWeekday at `time` (Pacific) the bot DMs everyone with
// one of `roles` and none of `excludeRoles`, asking for hours and tasks for that Mon–Sun week.
// hrAfterDays later it posts who hasn't answered in hrChannel, tagging hrRole. Unlike /timesheet
// (pay periods), this runs now and covers unpaid interns too.
export const hours = {
  promptWeekday: 5, // 0 = Sunday … 5 = Friday
  time: '17:00',
  hrAfterDays: 2, // Friday 5 PM → Sunday 5 PM
  roles: ['employee', 'contractor'],
  excludeRoles: ['leadership'],
  hrChannel: 'hr-team',
  hrRole: 'hr',
  // Who can see /hours status, export and preview, and press "remind". Owner and Admin always can.
  viewerRoles: ['hr', 'leadership'],
  maxHours: 80, // per week
};

// Employer tax deadlines. Confirm the list with your accountant; it is a starting point, not
// tax advice. Dates falling on a weekend are shown on the next Monday (holidays aren't adjusted).
export const taxes = {
  remindDaysBefore: [14, 3],
  annual: [
    { name: 'W-2s to employees and SSA', month: 1, day: 31 },
    { name: '1099-NEC to contractors and IRS', month: 1, day: 31 },
    { name: 'Form 940 (federal unemployment, annual)', month: 1, day: 31 },
    { name: 'California DE 9 / DE 9C (Q4)', month: 1, day: 31 },
    { name: 'Form 941 (Q4)', month: 1, day: 31 },
    { name: 'Form 941 (Q1)', month: 4, day: 30 },
    { name: 'California DE 9 / DE 9C (Q1)', month: 4, day: 30 },
    { name: 'Form 941 (Q2)', month: 7, day: 31 },
    { name: 'California DE 9 / DE 9C (Q2)', month: 7, day: 31 },
    { name: 'Form 941 (Q3)', month: 10, day: 31 },
    { name: 'California DE 9 / DE 9C (Q3)', month: 10, day: 31 },
  ],
  // Only applies if you're a monthly depositor. Semiweekly depositors: remove this.
  monthly: [
    { name: 'Federal + California payroll tax deposit (monthly depositor)', day: 15 },
  ],
};

// The company calendar from the operating plan ("AYC IT Healthcare: Launch and Operating Plan").
// Each item posts in `channel` at reminderHour (Pacific), tagging `role`, on its date and
// `remindDaysBefore` days ahead (default: on the day only). `note` is added under the reminder;
// {#channel-key} there becomes a channel link. Schedules:
//   every: 'week', weekday (0 = Sunday ... 6 = Saturday)
//   every: 'month', day             every: 'quarter', day (Jan, Apr, Jul, Oct)
//   every: 'year', month, day       every: 'years', n, from: 'YYYY-MM-DD'
//   on: 'YYYY-MM-DD'                (once)
// Monthly, quarterly, yearly and one-off dates that land on a weekend move to Monday.
// A meeting with `time: 'HH:MM'` (24-hour, Pacific; optional `until` for the end) pings `role` in
// `channel` pingMinutesBefore it starts, instead of the morning post on the day. Add
// remindDaysBefore to get the morning posts as well. Without a time, a meeting gets no ping.
// Filing and tax dates are a starting point, not tax advice: confirm them with the CPA.
export const calendar = {
  reminderHour: 9,
  pingMinutesBefore: 60,
  items: [
    // Leadership, liaison sync and quarterly review: add `time` once it's set.
    { key: 'leadership-weekly', name: 'Leadership meeting: pipeline, hiring, operations', every: 'week', weekday: 1, channel: 'leadership-chat', role: 'leadership' },
    {
      key: 'liaison-sync', name: 'Liaison sync: what each department needs from the others this week', every: 'week', weekday: 4,
      channel: 'liaison-sync', role: 'liaison', note: 'Log every handoff as its own post in {#handoff-log}.',
    },
    { key: 'healthcare-weekly', name: 'Healthcare department meeting', every: 'week', weekday: 5, time: '09:00', channel: 'research-general', role: 'research' },
    { key: 'datasci-weekly', name: 'Data Science department meeting', every: 'week', weekday: 5, time: '18:00', until: '19:00', channel: 'ds-general', role: 'datasci' },
    { key: 'month-close', name: 'Month close: books and P&L; the CEO reviews the bank reconciliation', every: 'month', day: 5, channel: 'finance-team', role: 'finance' },
    { key: 'access-review', name: 'Access review: remove anyone who left from Drive, GitHub, Railway and Discord', every: 'month', day: 1, channel: 'audits-and-risk', role: 'compliance' },
    {
      key: 'backup-restore-test', name: 'Backup restore test', every: 'month', day: 15, channel: 'backups', role: 'leadership',
      note: 'Download last night\'s file from {#backups} and open it in DB Browser for SQLite to check it reads.',
    },
    { key: 'quarterly-review', name: 'Quarterly review: operating plan, SOPs, insurance, grant and investor pipeline', every: 'quarter', day: 1, channel: 'leadership-chat', role: 'leadership' },
    {
      key: 'hipaa-annual', name: 'HIPAA risk assessment and training refresh for everyone, interns included', every: 'year', month: 1, day: 15,
      channel: 'hipaa-and-policies', role: 'compliance', remindDaysBefore: [14, 0],
    },
    { key: 'form-1065-568', name: 'Form 1065 and CA Form 568, with K-1s to the members', every: 'year', month: 3, day: 15, channel: 'taxes', role: 'finance', remindDaysBefore: [30, 14, 3] },
    { key: 'ca-annual-tax', name: '$800 California LLC annual tax (FTB 3522)', every: 'year', month: 4, day: 15, channel: 'taxes', role: 'finance', remindDaysBefore: [30, 14, 3] },
    {
      key: 'ca-first-annual-tax', name: 'First $800 California LLC annual tax', on: '2027-01-15', channel: 'taxes', role: 'finance', remindDaysBefore: [30, 14, 3],
      note: 'Due the 15th day of the 4th month after the LLC was formed. Confirm the date with the CPA.',
    },
    {
      key: 'llc-12-initial', name: 'File the Statement of Information (LLC-12)', on: '2026-12-21', channel: 'leadership-chat', role: 'leadership', remindDaysBefore: [30, 14, 3],
      note: 'It is due within 90 days of filing the Articles of Organization. Check the date against the filing.',
    },
    {
      key: 'llc-12', name: 'Statement of Information (LLC-12), every 2 years', every: 'years', n: 2, from: '2028-09-30', channel: 'leadership-chat', role: 'leadership', remindDaysBefore: [30, 14],
      note: 'Due by the end of the month the Articles were filed, every 2 years. Check the month against the filing.',
    },
    { key: 'apple-enrollment', name: 'Apple Developer: accept the Program License Agreement and pay the $99 membership', on: '2026-10-19', channel: 'leadership-chat', role: 'leadership' },
  ],
};

// Client tracker (/client). Installment and maintenance-invoice reminders go to `channel`.
export const clients = {
  channel: 'invoices-billing',
  role: 'finance',
  // Who can see and change clients. Owner and Admin are always allowed.
  managerRoles: ['finance', 'leadership', 'sales'],
  reminderHour: 9,
  // Added once if no client has the name; after that, /client is the only way to change it.
  seed: [
    {
      name: 'Sample Health Pharmacy', address: '100 Example Blvd, Anytown, CA 90000', services: 'Website + mobile app',
      priceUsd: 10000, status: 'confirmed', securedBy: 'Avery Ellis',
      notes: 'First client. Paid in installments, first month free, maintenance locked in for 6 months. Schedule still to be set.',
    },
  ],
};

// Nightly copy of the bot database (contracts, timesheets, weekly hours, onboarding, clients). Copies stay on
// the volume (newest `keep`) and each night's file is posted to `channel` (Admin + Leadership).
export const backup = {
  hour: 3,
  keep: 7,
  channel: 'backups',
  maxUploadMb: 10, // Discord's limit for a server without boosts
};

// /liaison add|remove: who can hand out the Liaison role, and who can receive it.
export const liaison = {
  managerRoles: ['hr', 'leadership'],
  eligibleRoles: ['employee', 'contractor'],
};

// Applicant interviews. Every Sunday at syncHour (Pacific) the bot reads the when2meet, a "days
// of the week" one the interviewers keep up to date, and opens the times when one of them is free
// for a whole interview on the Calendly event `eventName` for the coming week (Monday to Sunday).
// Each booking goes to the applicant's track lead if they're free then, otherwise to whoever is
// free with the fewest interviews that week, and is posted in `channel` pinging them. Needs
// CALENDLY_TOKEN; the event must be a one-on-one event type, and the bot rewrites its hours every
// week.
export const interviews = {
  when2meetUrl: 'https://www.when2meet.com/?00000000-XXXXX',
  eventName: 'AYC IT Healthcare | 30 Minute Interview', // calendly.com/example-org/30min, linked from the Wellfound outreach
  // Later rounds have their own Calendly events, whose hours are set by hand. The bot only
  // announces these: each booking goes to `person` in `channel`, whatever the when2meet says.
  // `label` finishes "you have a ...".
  laterRounds: [
    { eventName: 'AYC IT Healthcare | 2nd Round Technical Interview', label: '2nd round technical interview', person: 'morgan' },
    { eventName: 'AYC IT Healthcare | 2nd Round Project Review', label: '2nd round project review', person: 'morgan' },
  ],
  channel: 'interviews',
  // `when2meet` is the name they signed in with there; `person` is a key from `people` in
  // server.config.js. Anyone else on the when2meet is ignored.
  interviewers: [
    { person: 'riley', when2meet: 'Riley' },
    { person: 'avery', when2meet: 'Avery Ellis' },
    { person: 'jordan', when2meet: 'Jordan P' },
    { person: 'morgan', when2meet: 'Morgan' },
  ],
  // Preferred interviewer by the role the applicant applied for on Wellfound (read from the
  // Wellfound emails in contact@). First match wins; used only when that person is free.
  tracks: [
    { label: 'Data Science', role: /data/i, person: 'avery' },
    { label: 'Software Engineering', role: /software|engineer/i, person: 'morgan' },
    { label: 'Healthcare', role: /health|research/i, person: 'riley' },
  ],
  // Interviewers agreed outside the bot: every booking on `date` goes to `person`, and the
  // Sunday re-check leaves it alone. Remove entries once the date has passed.
  fixed: [
    { date: '2026-10-27', person: 'jordan' },
  ],
  // Sent through Calendly's cancellation email by `npm run interviews:reschedule`. {link} is the
  // event's booking page.
  rescheduleNote: 'We\'ve updated our interview schedule, so we had to cancel this time, sorry for the trouble. Please pick a new time here: {link}. AYC IT Healthcare',
  syncHour: 20, // Sundays
  pollMinutes: 5, // how often to look for new and cancelled bookings
  pingMinutesBefore: 60, // the interviewer is pinged under the booking this long before it starts
  // Who can use /interviews. Owner and Admin are always allowed.
  managerRoles: ['hr', 'leadership'],
};

// IT tickets (/it-ticket): each is a private thread in `channel` between the employee and
// `handlers`, keys from `people` in server.config.js. Handlers need 'manage' on the channel in
// server.config.js too, or they can't open the threads. Owner and Admin can always act on a ticket.
export const tickets = {
  channel: 'it-tickets',
  handlers: ['morgan'],
};

const roundTwoProject = { from: /^(?!.*@aycit\.org$)/i, person: 'morgan', label: '2nd round project mail.' };

export const mail = {
  host: process.env.IMAP_HOST || 'mail.spacemail.com',
  port: Number(process.env.IMAP_PORT || 993),
  mailbox: 'INBOX',
  defaultChannel: 'company-inbox',
  // Each email is posted in full with its attachments, so staff never need the mailbox password.
  // Set to false to post only sender + subject (and turn off Reply).
  showBody: true,
  // Emails larger than this aren't downloaded: the body still posts and the files are listed.
  maxDownloadMB: 60,
  // Files too large for Discord go to the MAIL_BUCKET_* bucket behind links this many days long
  // (7 at most), then are deleted. Without the bucket they're only listed.
  linkDays: 7,
  // Reply (from the address the email went to) and /email (new mail from an address you look
  // after) send over SMTP with the mailbox's own login and file a copy in Sent. A personal address
  // sends only for its owner; the others for whoever can see their inbox channel. `replies: false`
  // turns both off. If Spacemail refuses an alias as From, set sendAsAlias to false: mail then
  // comes from SPACEMAIL_USER with the alias as Reply-To.
  replies: true,
  sendAsAlias: true,
  maxSendMB: 18, // attachments on one /email, in all (they grow by a third when encoded)
  smtpHost: process.env.SMTP_HOST || 'mail.spacemail.com',
  smtpPort: Number(process.env.SMTP_PORT || 465),
  fromName: 'AYC IT Healthcare',
  // The business-card addresses are aliases of contact@aycit.org, so they all arrive in the one
  // mailbox above. Mail posts in the channel of every alias in its To, Cc or X-Original-To
  // (Bcc), once each, and `routes` below apply only when contact@ got it too or no alias did.
  // `person` (a key from `people` in server.config.js) marks a private inbox: the post pings
  // that person and has no Claim button. The department inboxes are shared by the team and
  // claimed like #company-inbox.
  inboxes: [
    { address: 'morgan@aycit.org', channel: 'inbox-morgan', person: 'morgan' },
    { address: 'riley@aycit.org', channel: 'inbox-riley', person: 'riley' },
    { address: 'avery@aycit.org', channel: 'inbox-avery', person: 'avery' },
    { address: 'jordan@aycit.org', channel: 'inbox-jordan', person: 'jordan' },
    { address: 'swe@aycit.org', channel: 'eng-inbox' },
    { address: 'datascience@aycit.org', channel: 'ds-inbox' },
    { address: 'healthcare@aycit.org', channel: 'research-inbox' },
  ],
  // Mail that should also ping `person`, whichever channel it posts in. `from`, `subject` and
  // `body` work as in `routes`, and the first match wins. Every take-home brief is set inside
  // Meridian and our first-contact outreach never names it, so Meridian plus "project" (often only
  // in the quoted letter) finds round-2 candidates however they titled the email or wrote in
  // through Wellfound. aycit.org senders are left out: our own mail and the website contact form,
  // where a patient or provider may well name Meridian.
  alerts: [
    { ...roundTwoProject, subject: /\b(2nd|second)[\s-]*round\b.*\bproject\b/i },
    { ...roundTwoProject, subject: /\bmeridian\b/i },
    { ...roundTwoProject, body: /\bmeridian\b[\s\S]*\bproject\b|\bproject\b[\s\S]*\bmeridian\b/i },
  ],
  // Mail to contact@aycit.org (or any address not listed above).
  // First matching rule wins; every condition given must match. `from`, `subject` and `body`
  // are regexes. `hideBody: true` keeps the body and attachments out of Discord (and offers no
  // Reply); `hideSubject: true` also replaces the subject with `label` (use it when the subject
  // itself carries personal details). Either one applies in every channel the email lands in.
  routes: [
    // aycit.org contact form (contact.php): "AYC IT enquiry - <name>", body starts "Audience:  ...".
    // Patient enquiries put the patient's name in the subject, so post only that one arrived.
    // Provider and patient enquiries post in #company-inbox next to the rest of the mail
    // (applicants, vendors), so the team watches one channel for anyone reaching out. The
    // all-healthcare site sends "Provider"; the old pharmacy-only form sent "Pharmacy".
    {
      subject: /^AYC IT enquiry/i, body: /^Audience:\s+Patient/m,
      channel: 'company-inbox', hideBody: true, hideSubject: true, label: 'Patient enquiry from aycit.org',
    },
    {
      subject: /^AYC IT enquiry/i, body: /^Audience:\s+(Provider|Pharmacy)/m,
      channel: 'company-inbox', label: 'Provider enquiry from aycit.org',
    },
    { subject: /partner|partnership|quote|demo/i, channel: 'company-inbox', label: 'Partner enquiry' },
    { subject: /invoice|receipt|billing|payment/i, channel: 'invoices-billing' },
    { from: /@(railway\.app|github\.com)$/i, channel: 'bot-status' },
  ],
  pollMinutes: 5, // fallback if IMAP IDLE drops silently
};

export const news = {
  everyMinutes: 15,
  firstRunItems: 3, // per feed, so a new channel isn't flooded
  maxItemsPerPoll: 5, // per feed
  feeds: [
    { name: 'NCPA', url: 'https://ncpa.org/rss.xml', channel: 'industry-news' },
    { name: 'Drug Topics', url: 'https://www.drugtopics.com/rss', channel: 'industry-news' },
    { name: 'Pharmacy Times', url: 'https://www.pharmacytimes.com/rss', channel: 'industry-news' },
    { name: 'Fierce Healthcare', url: 'https://www.fiercehealthcare.com/rss/xml', channel: 'industry-news' },
    {
      name: 'FDA Recalls', url: 'https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/recalls/rss.xml', channel: 'drug-recalls',
      // FDA's feed mixes food with drugs and devices. Keep what a pharmacy would act on.
      // `include`/`exclude` are matched against the title and summary.
      include: /\b(tablets?|capsules?|inject(ion|able)s?|oral|suspension|ointment|patch(es)?|inhalers?|vials?|syringes?|insulin|glucose|meters?|pharmac\w*|drugs?|medications?|medicines?|prescription|Rx|USP|mg|mcg|supplements?|sterile|compounded|ophthalmic|eye drops|nasal spray|devices?|sildenafil|tadalafil)\b/i,
      exclude: /\b(ice cream|listeria|salmonella|e\. coli|foreign object|undeclared (milk|eggs?|peanuts?|soy|wheat|tree nuts?|sesame|fish|shellfish|almonds?))\b/i,
    },
    { name: 'CISA Advisories', url: 'https://www.cisa.gov/cybersecurity-advisories/all.xml', channel: 'security-advisories' },
    { name: 'HIPAA Journal', url: 'https://www.hipaajournal.com/feed/', channel: 'security-advisories' },
  ],
};
