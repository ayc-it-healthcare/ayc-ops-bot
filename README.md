# AYC Ops Bot (public snapshot)

> A public snapshot of the Discord operations platform that runs AYC IT Healthcare's internal workspace, designed and built by **Youssef Dessouky** (Co-Founder & CTO). Real names, Discord IDs, addresses, client details and ownership figures are replaced with placeholders, and the production bot deploys from a private repository. All 132 tests pass on this snapshot (`npm test`).
>
> **What it does:** routes the company mailbox (IMAP) into per-person and department inboxes with replies sent over SMTP; runs onboarding with HR approval, e-signed contracts rendered to PDF, weekly hours check-ins, IT tickets, Calendly interview scheduling with interviewer assignment, a client tracker, news feeds, nightly SQLite backups and an audit log. Patient data stays out by design: AutoMod and the bot block or redact SSN and card numbers.
>
> **Stack:** Node.js, discord.js, SQLite (better-sqlite3), imapflow, nodemailer, pdfkit, node:test, deployed on Railway. The whole server layout (roles, channels, permissions) is declared in config and applied with a dry-run-first setup script.

Server layout and automation for the AYC IT Healthcare Discord.

- **`npm run setup`** makes the server match `config/server.config.js`: roles, channels, permissions, AutoMod, webhooks and starter messages. Safe to re-run; add `-- --dry-run` to preview.
- **`npm start`** runs the bot: onboarding with HR approval, `/offboard`, timesheets and payroll reminders, tax deadlines, contact@aycit.org email posted in full with attachments, in personal and department inboxes you can reply from, news feeds, private document and incident threads, contract signing, the company calendar, the client tracker, nightly database backups, department liaisons, and the audit log.

> **No PHI in Discord.** Discord is not HIPAA-compliant and won't sign a BAA. The design keeps patient data out: AutoMod blocks SSN and card patterns, the bot rejects them in forms and replies and redacts them from posted email, patient enquiries from aycit.org are posted without details (no body, attachments or Reply), and dispatch uses order IDs only. Other email is posted in full with its attachments, which the bot can't scan, so ask partners and providers never to send patient records to the business-card addresses.

## First-time setup

### 1. Create the bot (Discord Developer Portal)
1. Go to <https://discord.com/developers/applications> > **New Application**, name it `AYC Bot`.
2. **Bot** tab: **Reset Token**, copy it into `.env` as `DISCORD_TOKEN`. Under **Privileged Gateway Intents**, turn on **Server Members Intent**. Turn **Public Bot** off.
3. **General Information** tab: copy **Application ID** into `.env` as `DISCORD_CLIENT_ID`.
4. In Discord: **User Settings > Advanced > Developer Mode** on. Right-click the server icon > **Copy Server ID**, paste as `GUILD_ID`.

### 2. Invite it
```
npm install
npm run invite-url
```
Open the printed link and approve. It asks for exactly the permissions the bot needs, no Administrator. If you already made roles by hand, drag **AYC Bot** above them in **Server Settings > Roles** (setup tells you if this is needed).

### 3. Build the server
```
npm run setup -- --dry-run     # preview every change
npm run setup                  # apply it
```
Then commit `config/guild-map.json` (channel and role IDs, not secrets) so the deployed bot has it. Webhook URLs are written to `webhooks.local.json`. Keep that file private; anyone with a URL can post to the channel. Discord's default `#general` is reused; its other defaults are listed and left alone unless you pass `--delete-unmanaged`.

### 4. Run it
```
npm start
```

## Deploying on Railway
1. Push this folder to a **private** GitHub repo.
2. Railway: **New Project > Deploy from GitHub repo**.
3. **Variables**: `DISCORD_TOKEN`, `GUILD_ID`, `SPACEMAIL_USER`, `SPACEMAIL_PASSWORD`, and `DATA_DIR=/data`. For download links to email attachments too large for Discord, add a bucket (**+ Create > Bucket**, e.g. `mail-files`) and set `MAIL_BUCKET`, `MAIL_BUCKET_ENDPOINT`, `MAIL_BUCKET_REGION`, `MAIL_BUCKET_ACCESS_KEY_ID` and `MAIL_BUCKET_SECRET_ACCESS_KEY` as references to its credentials.
4. **Settings > Volumes**: add a volume mounted at `/data`. This keeps timesheets, onboarding requests, contracts, clients and "already posted" markers across deploys. Turning on Railway's volume backups there is a good second copy alongside the bot's own nightly backups.
5. Keep **one replica**. Two copies would post everything twice.

When a change adds channels or roles, run `npm run setup` (and commit `config/guild-map.json`) **before** pushing, so the new channels exist when the deployed bot starts.

`railway.json` sets the start command and restarts the bot if it crashes.

## Everyday changes
| Change | Where |
|---|---|
| Channels, roles, who sees what | `config/server.config.js`, then `npm run setup -- --dry-run` and `npm run setup` |
| Welcome, rules and policy messages | `config/content/*.md`, then `npm run setup`. `{#channel-key}` and `{@role-key}` become mentions |
| Pay schedule | `config/bot.config.js` > `payroll`. Set `confirmed: true` to start employee reminders |
| Weekly hours: who is asked, when, where HR's follow-up goes | `config/bot.config.js` > `hours` |
| Tax deadlines | `config/bot.config.js` > `taxes`. Confirm the list with your accountant |
| Email routing, bodies, attachments and replies | `config/bot.config.js` > `mail` |
| Who gets a personal inbox, and which address goes where | `people` in `config/server.config.js` plus an inbox channel there, then `mail.inboxes` in `config/bot.config.js`. Run setup before pushing |
| News feeds | `config/bot.config.js` > `news.feeds` |
| Contract text | `config/contracts/*.md`. Bump the template `version` in `config/contracts.config.js`, then `npm run contracts:preview` |
| Roles, duties, learning plans, founders | `config/contracts.config.js` |
| Company calendar: meetings and filing deadlines | `config/bot.config.js` > `calendar` |
| Meeting times (for the 1-hour ping) | `time: 'HH:MM'` (and optional `until`) on the meeting in `config/bot.config.js` > `calendar.items` |
| Client tracker channel, access, seeded clients | `config/bot.config.js` > `clients` |
| Backup time, copies kept, upload limit | `config/bot.config.js` > `backup` |

## Commands
| Command | Who | What |
|---|---|---|
| `/invite new-hire` | HR, Leadership | Single-use invite, expires in 7 days, logged |
| `/offboard` | HR, Leadership, Admin | Removes the person and sends Finance a California final-paycheck notice |
| `/hours log` · `mine` | Everyone onboarded | Log or update your hours and tasks for a week; your recent weeks |
| `/hours status` · `export` · `preview` | HR, Leadership | Who has logged a week, CSV with tasks and blockers, send yourself the weekly DM |
| `/timesheet submit` · `view` | Employees | Log hours for a pay period |
| `/payroll schedule` | Everyone | Next paydays (Finance also sees tax deadlines) |
| `/payroll status` · `export` | Finance, Leadership | Who's missing, CSV export |
| `/report-incident` | Everyone onboarded | Private thread with Compliance |
| `/it-ticket` | Everyone onboarded | Private, numbered thread with IT, with Claim and Resolve buttons |
| `/email` | Anyone with an inbox | Write a new email from an aycit.org address you look after, with attachments |
| `/contract send` | HR, managing members | Send an agreement to sign in a private thread |
| `/contract mine` | Everyone | Your signed agreements as PDFs |
| `/contract list` · `pool` | HR, managing members | Agreement status; how much of the 8% equity pool is used |
| `/calendar` | Everyone | Upcoming meetings and deadlines in channels you can see |
| `/client list` · `view` · `add` · `status` · `installment` · `paid` · `maintenance` · `note` | Finance, Leadership, Sales | Clients, what they owe and when, maintenance terms |
| `/backup run` | Leadership, Admin | Back up the database now and post it to #backups |
| `/liaison add` · `remove` · `list` | HR, Leadership | Give or remove the Liaison role |
| `/interviews week` · `sync` | HR, Leadership | This week's interviews and who takes each; update Calendly from the when2meet now |

## Company calendar, clients, backups and liaisons
- **Calendar.** Every morning at 9 AM Pacific, the bot posts the operating plan's recurring meetings and filing deadlines (LLC-12, the $800 California tax, Form 1065/568, yearly HIPAA training…) in the owning team's channel, tagging that team. Deadlines also get warnings 30, 14 and 3 days ahead. The dates are a starting point; confirm tax dates with the CPA.
- **Meeting pings.** A meeting with a `time` (Pacific) tags its whole department in its channel an hour before it starts (`calendar.pingMinutesBefore`), instead of the 9 AM post. Each meeting is pinged once, even if the bot restarts. A bot that comes back during the hour still pings; one that comes back after the start doesn't. Today that's the Healthcare department meeting (Fridays 9 AM, @Research in #research-general) and the Data Science meeting (Fridays 6–7 PM, @Data Science in #ds-general). Leadership, liaison sync and quarterly review have no time yet, so they only get the morning post until you add one.
- **Clients.** `/client` keeps each client's contract value, scheduled payments and maintenance terms. Finance is reminded in #invoices-billing 3 days before a payment is due, on the day, and a week late if it's still unpaid. Maintenance invoices are reminded on each monthly date, skipping free months. Sample Health Pharmacy is added automatically from `clients.seed`. Business details only: never patient information.
- **Backups.** At 3 AM the bot copies its database to `/data/backups` (newest 7 kept) and posts the file to #backups, which only Admin and Leadership can see. Restore a copy by stopping the bot and replacing `/data/ayc.db` with it.
- **Liaisons.** HR or Leadership run `/liaison add` to give someone the Liaison role, which opens the 🤝 LIAISONS category: #liaison-sync, a bridge channel for each pair of departments, and the #handoff-log forum. The weekly sync reminder posts on Thursdays.

## Weekly hours
- **Friday 5 PM Pacific** the bot DMs everyone with the Employee or Contractor role, except Leadership, about that Monday–Sunday week. The **Log my hours** button opens a form: hours, what they worked on, and anything blocking them. Pressing it again (**Update**) changes the entry. `/hours log` in the server does the same for anyone whose DMs are closed.
- **Sunday 5 PM** the bot posts in #hr-team, tagging @HR: how many logged, who hasn't, whose DMs are closed (HR has to reach them directly), any blockers, and a CSV with everyone's tasks. **DM a reminder** re-sends the button to everyone still missing, at most once a day each. An entry that arrives after the follow-up gets a short "late entry" line, so HR knows it's handled.
- Each week is asked about once and reported once, even if the bot restarts. Someone onboarded after Friday's DMs is asked from the next week. A week nobody was asked about (for example, the bot was down all weekend) gets no follow-up.
- Hours tracking is separate from `/timesheet`, which is for paid pay periods and stays off until `payroll.confirmed`. Text that looks like an SSN or card number is refused; no patient details belong in it.

## Email inboxes
The business-card addresses (morgan@, riley@, avery@, jordan@, swe@, datascience@, healthcare@aycit.org) are Spacemail aliases of contact@aycit.org, so everything arrives in that one mailbox. The bot posts an email in the channel of every address it went to: everyone in To and Cc, plus a Bcc'd address, which Spacemail stamps on its copy as `X-Original-To`. Each channel gets it once, even when Spacemail delivers a copy per alias (the bot remembers the Message-ID).
- **Personal inboxes** (📬 INBOXES / #inbox-*name*): only that person can see the channel, not Leadership or Admin. Each post pings them, and they can delete or pin mail they've handled. Discord always shows the server owner every channel.
- **Department inboxes** (#eng-inbox, #ds-inbox, #research-inbox): shared by the department, with a Claim button like #company-inbox.
- **contact@aycit.org** follows `mail.routes`: #company-inbox, #invoices-billing, #bot-status. Mail to aliases only (contact@ not in To, Cc or Bcc) skips the routes.
- **The whole email** is posted: its text (SSN and card numbers redacted; an email too long for one post comes with `email.txt`) and its attachments, ten to a message. Logos embedded in the email's design are left out. Files over Discord's upload limit (10 MB, more on a boosted server) go to the Railway bucket and are linked for 7 days, then deleted; without the bucket they're only listed. Emails over 60 MB (`mail.maxDownloadMB`) aren't downloaded, so their files are only listed.
- **Reply** opens a form in Discord. The bot emails the sender (their Reply-To, else From) from the address the channel stands for: morgan@ in #inbox-morgan, swe@ in #eng-inbox, contact@ in the routed channels. It threads under the original, files a copy in Spacemail's Sent folder, and posts "↩️ *Name* replied" under the email, plus an audit-log entry. Personal inboxes reply in their owner's name; shared ones as "AYC IT Healthcare", signed with the replier's name. Text that looks like an SSN or card number is refused. If Spacemail ever refuses an alias as the sender, set `mail.sendAsAlias: false`: replies then come from contact@ with the alias as Reply-To.
- **`/email`** writes a new email: pick a From address (the list offers only yours), then fill in To, Cc, subject, message and up to 10 attachments (18 MB in all). It goes out like a reply: filed in Sent, shown in that address's inbox channel ("📤 *Name* emailed from …") and in the audit log. If sending fails, your message comes back to you so it isn't lost.
- **Who can send as which address** (Reply and `/email`): a personal address only by its owner, even though the server owner can see every inbox; swe@, datascience@ and healthcare@ by whoever can see their inbox channel; contact@ by whoever can see #company-inbox.
- **Alerts** (`mail.alerts`) ping someone without changing where mail posts. Round-2 candidates' project mail pings Morgan once, in the first shared channel it lands in. It's recognised by "2nd/second round" with "project" in the subject, or by Meridian (subject, or body with "project"), which also catches replies to the project letter and Wellfound messages. Mail from aycit.org addresses, including the website contact form, never matches.

Staff read and answer mail here, so they never need the mailbox password. Keep it that way: the mail itself is all in the contact@ mailbox, so anyone with that password can read every inbox, personal ones included, in webmail. Only whoever holds the password sees patient enquiries and files the bot couldn't post. When someone leaves, remove their alias in Spacemail and their entry from `mail.inboxes`.

## IT tickets
Employees run `/it-ticket` or press the button in #it-tickets. The form asks for a summary, details, a category and an urgency, then the bot opens a private thread named `IT-0001 · summary` with the employee and everyone in `tickets.handlers` (Morgan), and pings them. Text that looks like an SSN or card number is refused. **Claim** is for handlers; **Resolve** is for handlers or the person who opened the ticket, and archives the thread. Replying reopens the thread, though the ticket stays marked resolved.

Tickets are saved in the `it_tickets` table, without the details, which stay in the thread. Lost devices, suspicious logins and exposed passwords belong in `/report-incident`, which goes to Compliance. To add a handler, add them to `tickets.handlers` in `config/bot.config.js`, give them `'@name': 'manage'` on #it-tickets in `config/server.config.js`, then run `npm run setup`.

## Interviews
First-round interviews are scheduled and assigned automatically; later rounds are only announced (see below). The interviewers keep their weekly availability on the [Interview Availability when2meet](https://www.when2meet.com/?00000000-XXXXX), a "days of the week" one, so it repeats every week. Applicants book on the Calendly event **AYC IT Healthcare | 30 Minute Interview** ([calendly.com/example-org/30min](https://calendly.com/example-org/30min)), the link in the Wellfound outreach message.
- **Sunday 8 PM (Pacific):** the bot reads the when2meet and rewrites the event's hours for Monday to Sunday. It offers only times when one interviewer is free for the whole interview. It posts the week's hours in #interviews. Booked interviews whose interviewer is no longer free go to someone who is.
- **Every 5 minutes:** each new booking goes to the first that applies:
  1. the person `fixed` for that date;
  2. the applicant's track lead, if free then: Data Science → Avery, Software Engineering → Morgan, Healthcare → Riley;
  3. whoever is free with the fewest interviews that week (ties: fewest overall, then the one who waited longest).
  The bot posts it in #interviews (HR and Leadership) with the role, and pings them. A cancellation gets a ❌ reply; a reschedule is a cancellation plus a new booking.
- **An hour before** (`interviews.pingMinutesBefore`), the bot replies under the booking and pings whoever takes it at that moment, for every round. It skips cancelled interviews, and anyone who was handed the interview within that hour, since the handover already pinged them.
- If the bot was down on Sunday evening, it runs on its next start. `/interviews sync` runs it any time.

**Later rounds.** The Calendly events in `interviews.laterRounds` (2nd Round Technical Interview and 2nd Round Project Review) have their hours set by hand. Every 5 minutes the bot posts each new booking in #interviews and pings that round's person (Morgan), whatever the when2meet says. These bookings don't count towards first-round load, and the Sunday re-check leaves them alone. A renamed event logs one warning in #bot-logs and is skipped until `interviews.laterRounds` matches it.

**Tracks come from Wellfound.** Wellfound has no API, so the bot reads its emails to contact@: "*Name* is interested in *Role*", the "*Name* and ayc it healthcare" emails when someone accepts your outreach (which quote the role), and "Next Steps – *Role* Application" replies. Calendly bookings are matched to them by email, then name; middle names and first-name-only bookings still match. On its first start the bot reads the past Wellfound mail too.

**Moving bookings that don't fit the when2meet.** `npm run interviews:reschedule -- --from 2026-10-28` lists every booking from that date on and whether someone is free for it. Nothing changes until you add `--apply`, which opens this week's hours and cancels the rest with `interviews.rescheduleNote`; Calendly emails that to each applicant with the booking link. `--keep "Name"` spares a booking. It needs `CALENDLY_TOKEN` in `.env` and only talks to Calendly.

Setup in Calendly:
1. The event must be a one-on-one event type and turned on. The bot overwrites its hours every week.
2. Set the date range to at least 14 days, start-time increments to 15 or 30 minutes, and a minimum notice.
3. Create a personal access token (Integrations & apps > API and webhooks) and set it as `CALENDLY_TOKEN` in Railway.

The settings, interviewers, tracks, fixed dates and when2meet link are in `config/bot.config.js` > `interviews`. Only one interview can happen at a time, because there is a single Calendly host.

## Contracts
Agreements are sent, signed and stored in Discord. The text lives in `config/contracts/`; `npm run contracts:preview` writes every one to `contracts-preview/` as a PDF for review.

| Agreement | For | Company signer |
|---|---|---|
| Founder Services, IP and Confidentiality Agreement | The 3 founders (CEO, COO, CFO) | A different founder |
| Team Member Equity and Services Agreement + Equity Grant | Leads and Staff in Software Engineering, Data Science, Research and HR | Any managing member; the equity grant needs the CEO (Operating Agreement §2.4) |
| Unpaid Educational Internship Agreement | Interns in those 4 departments | Any managing member |

How it works:
1. `/contract send` opens a private thread (in `#contract-signing`, or `#founder-agreements` for founders) with the PDF and a **Review & sign** button. The person must be onboarded first.
2. They type their full legal name and confirm. Then a managing member presses **Sign for the Company**.
3. The executed PDF, with a signature certificate (Discord accounts, times, and a SHA-256 fingerprint of the text), is stored in the database, filed in `#contracts-archive` (founders: `#founder-agreements`) and DMed to the signer.

**Order for a new server:** the owner sends the 3 founder agreements first. Signing your founder agreement links your Discord account to your officer role; each founder agreement is countersigned by another founder. After that, managing members can sign for the Company, and HR can send agreements.

Example, the HR Lead with 4% equity (48-month vesting, 12-month cliff by default):
```
/contract send member:@Jordan contract:"Human Resources: Human Resources Lead (Lead)" legal_name:"Jordan Price" equity_percent:4
```

## Tests
```
npm test
```
These cover who can see each channel (like Discord's "View Server As Role"), that re-running setup changes nothing, pay-period and tax-date math, email routing and redaction, that every form fits Discord's limits, and the full contract flow (send, sign, countersign, file) against a stand-in Discord.
