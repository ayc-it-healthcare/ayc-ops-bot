// The AYC IT Healthcare Discord layout. `npm run setup` makes the server match this file.
// Edit here, run `npm run setup -- --dry-run`, review, then `npm run setup`.
//
// Access levels (see src/lib/permissions.js):
//   hidden   can't see the channel
//   read     see + read history, can't post (reactions still allowed)
//   discuss  read + start/join threads, no top-level posts (good for feeds)
//   reply    read + post only inside threads they were added to (private request threads)
//   write    normal member: post, thread, voice
//   manage   write + delete/pin others' messages, manage threads (sees all private threads)
//   none     remove an inherited entry
//
// Every category automatically adds: everyone=hidden, bot=manage, admin=manage, leadership=write.
// A channel's `access` is merged over its category's. Access keys are role keys, or `@` and a
// key from `people` for one person (e.g. '@jordan').

import { PermissionFlagsBits as P } from 'discord.js';

// Colors come from the aycit.org palette (style.css :root), with a few tints so names stay
// readable on Discord's dark theme.
export const roles = [
  // Top to bottom. Setup keeps them in this order, directly under the bot's own role.
  {
    key: 'owner', name: 'Owner', color: 0xE2954A, hoist: true, mentionable: false,
    // Cosmetic: the server owner already has every permission. Setup gives this role to the owner.
    permissions: [],
  },
  {
    key: 'admin', name: 'Admin', color: 0xAA432C, hoist: true, mentionable: false,
    permissions: [
      P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks, P.ViewAuditLog,
      P.KickMembers, P.ModerateMembers, P.ManageNicknames, P.ManageMessages, P.PinMessages,
      P.ManageThreads, P.ManageEvents, P.CreateEvents, P.CreateInstantInvite, P.MentionEveryone,
    ],
  },
  {
    key: 'leadership', name: 'Leadership', color: 0x3B9E70, hoist: true, mentionable: true,
    // ManageNicknames also makes /offboard visible to them.
    permissions: [P.CreateInstantInvite, P.ManageNicknames, P.MentionEveryone, P.ManageEvents, P.CreateEvents],
  },
  {
    key: 'hr', name: 'HR', color: 0xDE5F98, hoist: true, mentionable: true,
    // Kick and Ban were granted to HR by hand on the live server and kept by decision (2026-10-17).
    // Prefer /offboard for departures: it logs them and sends Finance the final-paycheck notice.
    permissions: [P.CreateInstantInvite, P.ManageNicknames, P.CreateEvents, P.KickMembers, P.BanMembers],
  },
  { key: 'finance', name: 'Finance & Payroll', color: 0xA0701C, hoist: true, mentionable: true, permissions: [] },
  { key: 'compliance', name: 'Compliance & Security', color: 0x98A19E, hoist: true, mentionable: true, permissions: [] },
  { key: 'eng', name: 'Software Engineering', color: 0x5B8DEF, hoist: true, mentionable: true, permissions: [] },
  { key: 'datasci', name: 'Data Science', color: 0x9B7EDE, hoist: true, mentionable: true, permissions: [] },
  { key: 'research', name: 'Research', color: 0x4F9C8F, hoist: true, mentionable: true, permissions: [] },
  { key: 'ops', name: 'Healthcare Operations', color: 0x2D5D55, hoist: true, mentionable: true, permissions: [] },
  { key: 'sales', name: 'Sales & Marketing', color: 0xD4A84B, hoist: true, mentionable: true, permissions: [] },
  // Intern liaisons between Software Engineering, Data Science and Research. Not a department:
  // HR and Leadership hand it out with /liaison, on top of the person's department role.
  { key: 'liaison', name: 'Liaison', color: 0x7FB8A4, hoist: false, mentionable: true, permissions: [] },
  { key: 'employee', name: 'Employee', color: 0, hoist: false, mentionable: false, permissions: [] },
  { key: 'contractor', name: 'Contractor', color: 0x6A7573, hoist: true, mentionable: false, permissions: [] },
  { key: 'pending', name: 'New Hire (Pending)', color: 0x98A19E, hoist: true, mentionable: false, permissions: [] },
];

// Server-wide permissions for @everyone. No ViewChannel: every category grants sight explicitly,
// so a role only sees what this file says it sees. No invites and no nickname changes (the bot
// sets "Name | Title" nicknames during onboarding).
export const everyonePermissions = [
  P.SendMessages, P.SendMessagesInThreads, P.CreatePublicThreads, P.ReadMessageHistory,
  P.AddReactions, P.EmbedLinks, P.AttachFiles, P.UseExternalEmojis, P.UseApplicationCommands,
  P.Connect, P.Speak, P.UseVAD, P.Stream,
];

// Shown in the onboarding department dropdown. HR approves before any role is granted.
export const departments = [
  { roleKey: 'eng', label: 'Software Engineering', description: 'Client websites and apps, integrations, the Meridian platform' },
  { roleKey: 'ops', label: 'Healthcare Operations', description: 'Client engagements, project delivery, healthcare operations' },
  { roleKey: 'datasci', label: 'Data Science', description: 'Dashboards, analytics and forecasting for clients' },
  { roleKey: 'research', label: 'Research', description: 'Healthcare research: studies, evidence reviews, needs assessments' },
  { roleKey: 'sales', label: 'Sales & Marketing', description: 'Client development, marketing, website' },
  { roleKey: 'compliance', label: 'Compliance & Security', description: 'HIPAA, licensing, security' },
  { roleKey: 'finance', label: 'Finance & Payroll', description: 'Payroll, taxes, billing' },
  { roleKey: 'hr', label: 'HR', description: 'People operations' },
  { roleKey: 'leadership', label: 'Leadership', description: 'Executive team' },
];

// People who get a private channel (the 📬 INBOXES category). discordId: Developer Mode on,
// right-click the person > Copy User ID.
export const people = [
  { key: 'morgan', name: 'Morgan Hale', discordId: '100000000000000142' },
  { key: 'riley', name: 'Riley Santos', discordId: '100000000000000143' },
  { key: 'avery', name: 'Avery Ellis', discordId: '100000000000000144' },
  { key: 'jordan', name: 'Jordan Price', discordId: '100000000000000145' },
];

const NO_PHI = 'No patient names, addresses, medications or other PHI.';
// Discord always shows the server owner every channel, so "only you" has that one exception.
const PRIVATE = 'Only you can see this channel (Discord always shows the server owner every channel).';

export const categories = [
  {
    key: 'start', name: '📌 START HERE',
    access: { everyone: 'read', hr: 'manage' },
    channels: [
      { key: 'welcome', name: 'welcome', topic: 'Welcome to AYC IT Healthcare.' },
      { key: 'rules-and-policies', name: 'rules-and-policies', topic: 'Read before you post. The no-PHI rule is not optional.' },
      { key: 'start-here', name: 'start-here', topic: 'New here? Press "Start onboarding" below.' },
    ],
  },
  {
    key: 'company', name: '📢 COMPANY',
    access: { employee: 'write', contractor: 'write', hr: 'write' },
    channels: [
      {
        key: 'announcements', name: 'announcements', topic: 'Company-wide news from Leadership and HR.',
        access: { employee: 'read', contractor: 'read', hr: 'manage', leadership: 'manage' },
      },
      { key: 'general', name: 'general', topic: `Company chat. ${NO_PHI}` },
      { key: 'wins-and-shoutouts', name: 'wins-and-shoutouts', topic: 'Celebrate teammates, deliveries and launches.' },
      {
        key: 'events-calendar', name: 'events-calendar', topic: 'All-hands, trainings, holidays and deadlines.',
        access: { employee: 'read', contractor: 'read', hr: 'manage', leadership: 'manage' },
      },
      { key: 'off-topic', name: 'off-topic', topic: 'Anything that is not work.' },
      { key: 'suggestions', name: 'suggestions', type: 'forum', topic: 'One post per idea. React to upvote.' },
      {
        key: 'tech-support', name: 'tech-support', type: 'forum',
        topic: `General tech questions, one post per topic; Software Engineering answers. For your own account or device, run /it-ticket. ${NO_PHI}`,
        access: { eng: 'manage' },
      },
      {
        // Each ticket is a private thread. A handler in bot.config.js > tickets needs 'manage' here.
        key: 'it-tickets', name: 'it-tickets', topic: 'Press the button or run /it-ticket for a private thread with IT. Never post passwords or PHI.',
        access: { employee: 'reply', contractor: 'reply', hr: 'reply', leadership: 'reply', '@morgan': 'manage' },
      },
    ],
  },
  {
    key: 'feeds', name: '🔔 FEEDS',
    access: { employee: 'discuss', contractor: 'discuss', leadership: 'discuss' },
    channels: [
      {
        key: 'company-inbox', name: 'company-inbox', topic: 'New mail to contact@aycit.org. Press Claim when you take one.',
        access: { employee: 'none', contractor: 'none', sales: 'discuss' },
      },
      { key: 'industry-news', name: 'industry-news', topic: 'Independent pharmacy and healthcare news (NCPA, Drug Topics, Pharmacy Times, Fierce Healthcare).' },
      { key: 'drug-recalls', name: 'drug-recalls', topic: 'FDA recalls, market withdrawals and safety alerts.' },
      { key: 'security-advisories', name: 'security-advisories', topic: 'CISA advisories and HIPAA breach news.' },
      {
        key: 'integrations', name: 'integrations', topic: 'Notifications from connected apps (webhooks).',
        access: { employee: 'none', contractor: 'none', eng: 'discuss' },
      },
      {
        key: 'bot-status', name: 'bot-status', topic: 'AYC Bot uptime and deploy notices.',
        access: { employee: 'none', contractor: 'none', eng: 'read' },
      },
    ],
  },
  {
    // Mail to each person's business-card address (bot.config.js > mail.inboxes). Leadership
    // and Admin are left out on purpose: each channel is its owner's alone. The owner manages
    // it, so they can delete or pin mail they have dealt with.
    key: 'inboxes', name: '📬 INBOXES',
    access: { admin: 'none', leadership: 'none' },
    channels: [
      { key: 'inbox-morgan', name: 'inbox-morgan', topic: `Mail sent to morgan@aycit.org. ${PRIVATE}`, access: { '@morgan': 'manage' } },
      { key: 'inbox-riley', name: 'inbox-riley', topic: `Mail sent to riley@aycit.org. ${PRIVATE}`, access: { '@riley': 'manage' } },
      { key: 'inbox-avery', name: 'inbox-avery', topic: `Mail sent to avery@aycit.org. ${PRIVATE}`, access: { '@avery': 'manage' } },
      { key: 'inbox-jordan', name: 'inbox-jordan', topic: `Mail sent to jordan@aycit.org. ${PRIVATE}`, access: { '@jordan': 'manage' } },
    ],
  },
  {
    key: 'payroll', name: '💰 PAYROLL & FINANCE',
    access: { finance: 'manage' },
    channels: [
      {
        key: 'payroll-announcements', name: 'payroll-announcements', topic: 'Pay schedule, paydays and timesheet reminders. Submit hours with /timesheet.',
        access: { employee: 'read' },
      },
      {
        key: 'finance-help', name: 'finance-help', topic: 'Questions for Finance. Never post bank, SSN or tax-form details; Finance will follow up privately.',
        access: { employee: 'write' },
      },
      { key: 'finance-team', name: 'finance-team', topic: 'Finance & Payroll team only.' },
      { key: 'payroll-processing', name: 'payroll-processing', topic: 'Run-payroll checklists, final-paycheck notices. Finance only.' },
      { key: 'timesheets', name: 'timesheets', topic: 'Log of /timesheet submissions. Finance only.' },
      { key: 'taxes', name: 'taxes', topic: 'Federal and California payroll tax deadlines. Documents live in secure storage; link them, never upload.' },
      { key: 'invoices-billing', name: 'invoices-billing', topic: 'Partner pharmacy invoices, vendor bills, receipts.' },
    ],
  },
  {
    key: 'hr', name: '👥 HUMAN RESOURCES',
    access: { hr: 'manage' },
    channels: [
      { key: 'hr-help', name: 'hr-help', topic: 'Questions for HR. Anything personal: ask for a private thread.', access: { employee: 'write' } },
      { key: 'time-off-requests', name: 'time-off-requests', type: 'forum', topic: 'One post per request: dates and coverage plan.', access: { employee: 'write' } },
      { key: 'hr-team', name: 'hr-team', topic: 'HR team only.' },
      { key: 'onboarding-approvals', name: 'onboarding-approvals', topic: 'New hire requests from #start-here. Approve or deny.' },
      { key: 'interviews', name: 'interviews', topic: 'Interviews booked on Calendly and who takes each one. AYC Bot assigns them from the when2meet.' },
      {
        key: 'contract-signing', name: 'contract-signing', topic: 'Your agreements open here in a private thread for signing. /contract mine for your copies.',
        access: { employee: 'reply', leadership: 'reply' },
      },
      { key: 'contracts-archive', name: 'contracts-archive', topic: 'Executed agreements, filed by AYC Bot. Read-only record.', access: { hr: 'read', leadership: 'read' } },
    ],
  },
  {
    key: 'docs', name: '📁 DOCUMENTS & POLICIES',
    access: { employee: 'read', hr: 'manage', compliance: 'manage' },
    channels: [
      { key: 'employee-handbook', name: 'employee-handbook', topic: 'Links to the current handbook.' },
      { key: 'policies', name: 'policies', topic: 'HIPAA, security, acceptable use, delivery procedures.' },
      { key: 'templates', name: 'templates', topic: 'Links to document templates.' },
      {
        key: 'document-requests', name: 'document-requests', topic: 'Press the button to open a private request thread with HR/Finance.',
        access: { employee: 'reply', finance: 'manage' },
      },
    ],
  },
  {
    key: 'eng', name: '💻 SOFTWARE ENGINEERING',
    access: { eng: 'write' },
    channels: [
      { key: 'eng-general', name: 'eng-general', topic: 'Engineering team chat.' },
      { key: 'eng-weekly-updates', name: 'eng-weekly-updates', topic: `Weekly update, one paragraph per person, due Fridays 5 PM PT: what you completed, what is in progress, what is next, and any blockers. ${NO_PHI}` },
      { key: 'eng-inbox', name: 'eng-inbox', topic: 'New mail to swe@aycit.org. Press Claim when you take one.', access: { eng: 'discuss' } },
      { key: 'meridian-app', name: 'meridian-app', topic: `Meridian patient app: features, bugs, releases. Use test data only. ${NO_PHI}` },
      { key: 'pharmacy-integrations', name: 'pharmacy-integrations', topic: 'RxConnect, Pioneer, RxQ, Liberty and other dispensing-system integrations.' },
      { key: 'eng-deployments', name: 'eng-deployments', topic: 'GitHub and Railway deploy notifications.', access: { eng: 'discuss' } },
      { key: 'eng-incidents', name: 'eng-incidents', topic: 'Outages and production issues. Thread per incident.' },
      { key: 'eng-huddle', name: 'Eng Huddle', type: 'voice' },
    ],
  },
  {
    key: 'datasci', name: '📊 DATA SCIENCE',
    access: { datasci: 'write' },
    channels: [
      { key: 'ds-general', name: 'ds-general', topic: 'Data Science team chat.' },
      { key: 'ds-inbox', name: 'ds-inbox', topic: 'New mail to datascience@aycit.org. Press Claim when you take one.', access: { datasci: 'discuss' } },
      { key: 'ds-delivery-analytics', name: 'ds-delivery-analytics', topic: 'Delivery times, zone coverage, routing.' },
      { key: 'ds-adherence', name: 'ds-adherence', topic: 'Adherence and refill analytics. Aggregates only.' },
      { key: 'ds-datasets', name: 'ds-datasets', topic: 'Dataset notes and links. De-identified data only; never upload PHI.' },
      { key: 'ds-huddle', name: 'Data Huddle', type: 'voice' },
    ],
  },
  {
    key: 'research', name: '🔬 RESEARCH',
    access: { research: 'write' },
    channels: [
      { key: 'research-general', name: 'research-general', topic: 'Research team chat.' },
      { key: 'research-inbox', name: 'research-inbox', topic: 'New mail to healthcare@aycit.org. Press Claim when you take one.', access: { research: 'discuss' } },
      { key: 'research-papers', name: 'research-papers', topic: 'Papers, studies and reading notes.' },
      { key: 'research-projects', name: 'research-projects', type: 'forum', topic: 'One post per project: question, method, status.' },
      { key: 'research-huddle', name: 'Research Huddle', type: 'voice' },
    ],
  },
  {
    key: 'ops', name: '🚚 HEALTHCARE OPERATIONS',
    access: { ops: 'write' },
    channels: [
      { key: 'ops-general', name: 'ops-general', topic: 'Operations team chat.' },
      { key: 'dispatch', name: 'dispatch', topic: `Live delivery coordination. Refer to orders by ID only. ${NO_PHI}` },
      { key: 'delivery-zones', name: 'delivery-zones', topic: 'Zone 1-4 coverage, routes and same-day cutoffs.' },
      { key: 'partner-pharmacies', name: 'partner-pharmacies', topic: 'Onboarded partner pharmacies: contacts, hours, handoff notes.' },
      { key: 'ops-scheduling', name: 'ops-scheduling', topic: 'Technician shifts and coverage.' },
      { key: 'dispatch-voice', name: 'Dispatch', type: 'voice' },
    ],
  },
  {
    key: 'sales', name: '📈 SALES & MARKETING',
    access: { sales: 'write' },
    channels: [
      { key: 'sales-general', name: 'sales-general', topic: 'Sales & Marketing team chat.' },
      { key: 'partner-pipeline', name: 'partner-pipeline', topic: 'Independent pharmacy prospects and partner inquiries from contact@aycit.org.' },
      { key: 'marketing-content', name: 'marketing-content', topic: 'Copy, decks, one-pagers and brand assets.' },
      { key: 'website', name: 'website', topic: 'aycit.org updates and requests.' },
      { key: 'social-media', name: 'social-media', topic: 'Social posts and scheduling.' },
      { key: 'sales-huddle', name: 'Sales Huddle', type: 'voice' },
    ],
  },
  {
    key: 'compliance', name: '🛡️ COMPLIANCE & SECURITY',
    access: { compliance: 'write' },
    channels: [
      { key: 'compliance-team', name: 'compliance-team', topic: 'Compliance team chat. AutoMod alerts land here.' },
      { key: 'hipaa-and-policies', name: 'hipaa-and-policies', topic: 'HIPAA program, BAAs, policy drafts.' },
      { key: 'licenses-and-certifications', name: 'licenses-and-certifications', topic: 'Pharmacy technician licenses, renewals, certifications.' },
      { key: 'audits-and-risk', name: 'audits-and-risk', topic: 'Risk assessments, audits, vendor reviews.' },
      {
        key: 'incident-reports', name: 'incident-reports', topic: 'Report a privacy or security incident. Each report is a private thread.',
        access: { employee: 'reply', contractor: 'reply', compliance: 'manage', leadership: 'manage' },
      },
      { key: 'compliance-huddle', name: 'Compliance Huddle', type: 'voice' },
    ],
  },
  {
    // Each department's liaison pair: one person faces each of the other two departments.
    key: 'liaison', name: '🤝 LIAISONS',
    access: { liaison: 'write' },
    channels: [
      { key: 'liaison-sync', name: 'liaison-sync', topic: 'All six liaisons. Weekly sync and anything that touches more than two departments.' },
      { key: 'eng-ds-bridge', name: 'eng-ds-bridge', topic: 'Software Engineering ↔ Data Science: data needs, APIs, schemas, dashboards.' },
      { key: 'eng-research-bridge', name: 'eng-research-bridge', topic: 'Software Engineering ↔ Research: requirements, user research, pharmacy workflows.' },
      { key: 'ds-research-bridge', name: 'ds-research-bridge', topic: 'Data Science ↔ Research: metrics, surveys, what the data can and cannot show.' },
      { key: 'handoff-log', name: 'handoff-log', type: 'forum', topic: `One post per handoff: from, to, what, by when. ${NO_PHI}` },
    ],
  },
  {
    key: 'leadership', name: '🏛️ LEADERSHIP',
    access: { leadership: 'manage' },
    channels: [
      { key: 'leadership-chat', name: 'leadership', topic: 'Leadership team only.' },
      { key: 'leadership-decisions', name: 'leadership-decisions', topic: 'Decision log: what, why, owner, date.' },
      { key: 'founder-agreements', name: 'founder-agreements', topic: 'Founder agreements: private signing threads and executed copies.' },
      { key: 'leadership-room', name: 'Leadership Room', type: 'voice' },
    ],
  },
  {
    key: 'admin', name: '⚙️ ADMIN',
    access: { leadership: 'read' },
    channels: [
      { key: 'audit-log', name: 'audit-log', topic: 'Joins, departures, role changes, onboarding and AutoMod events.' },
      { key: 'bot-logs', name: 'bot-logs', topic: 'AYC Bot errors and diagnostics.' },
      { key: 'backups', name: 'backups', topic: 'Nightly copies of the bot database (contracts, timesheets, clients). Admin and Leadership only; never share outside.' },
    ],
  },
  {
    key: 'voice', name: '🔊 VOICE',
    access: { employee: 'write', contractor: 'write' },
    channels: [
      { key: 'all-hands', name: 'All-Hands', type: 'voice' },
      { key: 'meeting-room-1', name: 'Meeting Room 1', type: 'voice' },
      { key: 'meeting-room-2', name: 'Meeting Room 2', type: 'voice' },
    ],
  },
];

// Webhook URLs are written to webhooks.local.json (git-ignored) for pasting into other apps.
// For GitHub, append /github to the URL.
export const webhooks = [
  { key: 'integrations', channel: 'integrations', name: 'Integrations' },
  { key: 'github', channel: 'eng-deployments', name: 'GitHub' },
  { key: 'railway', channel: 'eng-deployments', name: 'Railway' },
];

// AutoMod regexes use Rust syntax. 13-16 digit runs catch card numbers without catching phone numbers.
export const automod = [
  {
    key: 'sensitive-data',
    name: 'Block SSNs and card numbers',
    regexPatterns: [
      String.raw`\b\d{3}-\d{2}-\d{4}\b`,
      String.raw`\b\d{3} \d{2} \d{4}\b`,
      String.raw`\b(?:\d[ -]?){13,16}\b`,
    ],
    blockMessage: 'Blocked: this looks like an SSN or card number. Never post those on Discord; ask HR or Finance for a secure link.',
    alertChannel: 'compliance-team',
  },
];

export const serverSettings = {
  verificationLevel: 'Medium',
  defaultMessageNotifications: 'OnlyMentions',
  explicitContentFilter: 'AllMembers',
  // Discord's own "X joined" messages are off; the bot logs joins to #audit-log instead.
  systemChannel: null,
};

// Messages setup posts and keeps up to date. Text lives in config/content/.
export const content = [
  { key: 'welcome', channel: 'welcome', file: 'welcome.md' },
  { key: 'rules', channel: 'rules-and-policies', file: 'rules.md', pin: true },
  {
    key: 'start-here', channel: 'start-here', file: 'start-here.md',
    button: { customId: 'onboarding:start', label: 'Start onboarding', style: 'Success', emoji: '👋' },
  },
  {
    key: 'document-requests', channel: 'document-requests', file: 'document-requests.md', pin: true,
    button: { customId: 'requests:document', label: 'Open a document request', style: 'Primary', emoji: '📄' },
  },
  {
    key: 'incident-reports', channel: 'incident-reports', file: 'incident-reports.md', pin: true,
    button: { customId: 'requests:incident', label: 'Report an incident', style: 'Danger', emoji: '🛡️' },
  },
  {
    key: 'it-tickets', channel: 'it-tickets', file: 'it-tickets.md', pin: true,
    button: { customId: 'requests:ticket', label: 'Open an IT ticket', style: 'Primary', emoji: '🎫' },
  },
  { key: 'employee-handbook', channel: 'employee-handbook', file: 'employee-handbook.md' },
  { key: 'policies', channel: 'policies', file: 'policies.md' },
  { key: 'templates', channel: 'templates', file: 'templates.md' },
  { key: 'dispatch', channel: 'dispatch', file: 'dispatch.md', pin: true },
  { key: 'contract-signing', channel: 'contract-signing', file: 'contract-signing.md', pin: true },
  { key: 'founder-agreements', channel: 'founder-agreements', file: 'founder-agreements.md', pin: true },
  { key: 'liaisons', channel: 'liaison-sync', file: 'liaisons.md', pin: true },
];
