import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import * as layout from '../config/server.config.js';
import * as config from '../config/bot.config.js';
import { openDb } from '../src/lib/db.js';
import { containsSensitive, redactSensitive } from '../src/lib/safety.js';
import { simpleParser } from 'mailparser';
import { embedLength } from 'discord.js';
import mail, {
  batches, bodyOf, composeReply, filesOf, inboxesFor, originalTo, parseRecipients, post, routeFor, uploadLimit,
} from '../src/modules/mail.js';
import { clean, selectNew, wanted } from '../src/modules/news.js';
import onboarding from '../src/modules/onboarding.js';
import requests from '../src/modules/requests.js';
import payroll from '../src/modules/payroll.js';
import news from '../src/modules/news.js';
import audit from '../src/modules/audit.js';
import contracts from '../src/modules/contracts.js';
import calendar from '../src/modules/calendar.js';
import clients from '../src/modules/clients.js';
import backup from '../src/modules/backup.js';
import liaison from '../src/modules/liaison.js';
import interviews from '../src/modules/interviews.js';
import hours from '../src/modules/hours.js';

const route = (mailMsg) => routeFor(config.mail.routes, { fromAddress: '', subject: '', text: '', ...mailMsg });

test('website patient enquiries are posted without subject, sender or body', () => {
  const r = route({
    fromAddress: 'contact@aycit.org',
    subject: 'AYC IT enquiry - Maria Lopez',
    text: 'Audience:  Patient\nName:      Maria Lopez\nEmail:     maria@example.com\n',
  });
  assert.equal(r.channel, 'company-inbox');
  assert.equal(r.hideSubject, true);
  assert.equal(r.hideBody, true);
});

test('website provider enquiries (and the old pharmacy form) go to the company inbox with their details', () => {
  for (const audience of ['Provider', 'Pharmacy']) {
    const r = route({ subject: 'AYC IT enquiry - Anytown Family Pharmacy', text: `Audience:  ${audience}\nName: Sam\n` });
    assert.equal(r.channel, 'company-inbox');
    assert.equal(r.label, 'Provider enquiry from aycit.org');
    assert.ok(!r.hideSubject);
  }
});

test('mail finds the inbox of every alias in X-Original-To, To and Cc, Bcc included', () => {
  const channels = (m) => inboxesFor(config.mail.inboxes, m).map((b) => b.channel);
  assert.deepEqual(originalTo(Buffer.from('X-Original-To: <Morgan@aycit.org>\r\n\r\n')), ['morgan@aycit.org']);
  assert.deepEqual(originalTo(Buffer.from('X-Original-To: swe@aycit.org\r\nX-Original-To: <jordan@aycit.org>\r\n')), ['swe@aycit.org', 'jordan@aycit.org']);
  assert.deepEqual(originalTo(undefined), []);
  // A Bcc'd alias is found from X-Original-To although To doesn't show it.
  assert.deepEqual(channels({ originalTo: ['morgan@aycit.org'], to: ['someone@else.com'] }), ['inbox-morgan']);
  assert.deepEqual(channels({ originalTo: ['datascience@aycit.org'] }), ['ds-inbox']);
  // Everyone in To and Cc gets it too, whichever copy this is.
  assert.deepEqual(channels({ originalTo: ['contact@aycit.org'], to: ['Jordan@aycit.org', 'healthcare@aycit.org', 'contact@aycit.org'] }), ['inbox-jordan', 'research-inbox']);
  assert.deepEqual(channels({ to: ['contact@aycit.org'] }), []);
});

// Emails through post(), with the channels they land in captured. Pass the same `db` to deliver
// several copies of one email.
process.env.SPACEMAIL_USER = 'contact@aycit.org';
const fakeDb = () => {
  const keys = new Set();
  const kv = new Map();
  return { once: (k) => !keys.has(k) && Boolean(keys.add(k)), kv: { get: (k) => kv.get(k), set: (k, v) => kv.set(k, v) } };
};
const noBucket = { enabled: () => false };

// A MIME source with a text body and `files`: { name, size, type, inline, cid }. `related` images
// sit with an HTML part in multipart/related, the way mail apps embed signature logos.
function mime({ subject, body, files = [], related = [], headers = '' }) {
  const part = (f) => [
    `Content-Type: ${f.type ?? 'application/octet-stream'}${f.name ? `; name="${f.name}"` : ''}`,
    `Content-Disposition: ${f.inline ? 'inline' : 'attachment'}${f.name ? `; filename="${f.name}"` : ''}`,
    ...(f.cid ? [`Content-ID: <${f.cid}>`] : []),
    'Content-Transfer-Encoding: base64', '', Buffer.alloc(f.size ?? 10, 65).toString('base64'),
  ].join('\r\n');
  const multipart = (type, boundary, parts) => `Content-Type: multipart/${type}; boundary="${boundary}"\r\n\r\n${parts.map((p) => `--${boundary}\r\n${p}\r\n`).join('')}--${boundary}--`;
  const text = `Content-Type: text/plain; charset=utf-8\r\n\r\n${body}`;
  const html = related.length && multipart('related', 'REL', [
    `Content-Type: text/html; charset=utf-8\r\n\r\n<p>${body}</p>${related.map((f) => `<img src="cid:${f.cid}">`).join('')}`,
    ...related.map((f) => part({ inline: true, type: 'image/png', ...f })),
  ]);
  const top = files.length || html ? multipart('mixed', 'MIX', [html || text, ...files.map(part)]) : `Content-Type: text/plain; charset=utf-8\r\n\r\n${body}`;
  return Buffer.from(`Subject: ${subject}\r\nMIME-Version: 1.0\r\n${headers}${top}\r\n`);
}

async function postAll({
  sentTo, to = sentTo, cc = [], subject = 'Hello', body = 'Hi there', from = { address: 'sender@example.com', name: 'Sender' },
  replyTo, files, related, headers, db = fakeDb(), bucket = noBucket, guild, raw = false,
}) {
  const sent = [];
  const ctx = { config, layout, db, bucket, guild, channel: async (key) => ({ send: async (m) => sent.push({ key, ...m }) }) };
  await post(ctx, {
    uid: 7, internalDate: new Date(), bodyStructure: null,
    envelope: {
      messageId: '<1@example.com>', from: [from], subject, ...(replyTo ? { replyTo: [replyTo] } : {}),
      to: [{ address: to }], cc: cc.map((address) => ({ address })),
    },
    headers: Buffer.from(`X-Original-To: <${sentTo}>\r\n\r\n`),
    source: mime({ subject, body, files, related, headers }),
  });
  if (raw) return sent;
  return sent.map(({ key, content, allowedMentions, components = [], files: f = [], embeds = [] }) => ({
    key, content, allowedMentions,
    buttons: components.flatMap((row) => row.toJSON().components.map((b) => b.label)),
    files: f.map((a) => a.name),
    embeds: embeds.map((e) => e.toJSON()),
  }));
}
async function posted(email) {
  const sent = await postAll(email);
  assert.equal(sent.length, 1);
  return sent[0];
}

test('a personal inbox post pings its owner only and has no Claim button', async () => {
  const jordan = layout.people.find((p) => p.key === 'jordan');
  const p = await posted({ sentTo: 'jordan@aycit.org' });
  assert.equal(p.key, 'inbox-jordan');
  assert.equal(p.content, `<@${jordan.discordId}>`);
  assert.deepEqual(p.allowedMentions, { users: [jordan.discordId] });
  assert.deepEqual(p.buttons, ['Reply']);
});

test('department and contact@ mail keep Claim and ping nobody; routes apply to contact@ only', async () => {
  const swe = await posted({ sentTo: 'swe@aycit.org', subject: 'Invoice #12' });
  assert.equal(swe.key, 'eng-inbox', 'alias mail skips the invoice route');
  assert.equal(swe.content, undefined);
  assert.deepEqual(swe.allowedMentions, { parse: [] });
  assert.deepEqual(swe.buttons, ['Claim', 'Reply']);
  assert.equal((await posted({ sentTo: 'contact@aycit.org', subject: 'Invoice #12' })).key, 'invoices-billing');
});

test('an email to several aliases posts once in each of their channels, however many copies arrive', async () => {
  const db = fakeDb();
  const email = { to: 'morgan@aycit.org', cc: ['riley@aycit.org', 'swe@aycit.org', 'contact@aycit.org'], db };
  const first = await postAll({ ...email, sentTo: 'morgan@aycit.org' });
  assert.deepEqual(first.map((p) => p.key), ['inbox-morgan', 'inbox-riley', 'eng-inbox', 'company-inbox']);
  const ping = (key) => `<@${layout.people.find((p) => p.key === key).discordId}>`;
  assert.deepEqual(first.map((p) => p.content), [ping('morgan'), ping('riley'), undefined, undefined]);
  // Spacemail's copies for the other aliases add nothing.
  for (const sentTo of ['riley@aycit.org', 'swe@aycit.org', 'contact@aycit.org']) assert.deepEqual(await postAll({ ...email, sentTo }), []);
  // A Bcc'd alias only shows up in its own copy, and only its inbox is new.
  const bcc = await postAll({ ...email, sentTo: 'jordan@aycit.org' });
  assert.deepEqual(bcc.map((p) => p.key), ['inbox-jordan']);
});

test('a Wellfound application is posted and its applicant remembered for interview assignment', async () => {
  const db = openDb(':memory:');
  const subject = 'Kai Bennett is interested in Software Engineer Intern at ayc it healthcare';
  const sent = await postAll({ sentTo: 'contact@aycit.org', subject, from: { address: 'talent@wellfound.com', name: 'Wellfound' }, db });
  assert.deepEqual(sent.map((p) => p.key), ['company-inbox']);
  assert.deepEqual(db.prepare('SELECT name, role FROM applicants').all(), [{ name: 'Kai Bennett', role: 'Software Engineer Intern' }]);
});

const morgan = layout.people.find((p) => p.key === 'morgan').discordId;

test('round-2 project mail pings Morgan, however the candidate wrote it', async () => {
  const emails = [
    { subject: '2nd Round Project – Casey Nolan' },
    { subject: 'Follow-up: 2nd Round Project Submission – Casey Nolan' },
    { subject: 'Re: AYC IT Healthcare — Software Engineer Internship: Second-Round Project', body: 'Thank you, I am excited to get started.' },
    { subject: 'Meridian Customer App - Jane Doe', body: 'Here is my repo.' },
    // Through Wellfound: only the body says what it's about.
    {
      subject: 'Re: Casey and ayc it healthcare', from: { address: 'conversation-1_a@remail.wellfound.com', name: 'Casey Nolan via Wellfound Match' },
      body: 'I am writing to follow up on the Meridian Customer App project submission that I emailed earlier.',
    },
  ];
  for (const email of emails) {
    const p = await posted({ sentTo: 'contact@aycit.org', ...email });
    assert.equal(p.key, 'company-inbox', email.subject);
    assert.equal(p.content, `<@${morgan}> 2nd round project mail.`, email.subject);
    assert.deepEqual(p.allowedMentions, { users: [morgan] });
    assert.ok(p.buttons.includes('Claim'), 'still claimable');
  }
});

test('other mail does not ping for a round-2 project', async () => {
  const emails = [
    // A current intern's weekly assignment, not a candidate.
    { subject: 'AYC Health Explorer – Project Submission', body: 'I am sharing an update on the research dashboard.' },
    { subject: 'Re: AYC IT Healthcare — Software Engineer Internship: Second-Round Technical Interview', body: 'I booked a time.' },
    { subject: 'Sumeet is interested in Software Engineer Intern at ayc it healthcare', from: { address: 'talent@wellfound.com', name: 'Wellfound' } },
    { subject: 'Min and ayc it healthcare', from: { address: 'no-reply@remail.wellfound.com', name: 'Min Cho via Wellfound' }, body: 'Tell us about your previous projects.' },
    // Patients and providers can name the app, and the website form sends from our own domain.
    { subject: 'AYC IT enquiry - Acme Pharmacy', from: { address: 'contact@aycit.org', name: 'AYC IT Enquiries' }, body: 'Audience:  Provider\nTell me about the Meridian project.' },
    // A partner naming the product, with no project in sight.
    { subject: 'Hello', body: 'Does Meridian integrate with our system?' },
  ];
  for (const email of emails) {
    const p = await posted({ sentTo: 'contact@aycit.org', ...email });
    assert.equal(p.content, undefined, email.subject);
    assert.deepEqual(p.allowedMentions, { parse: [] }, email.subject);
  }
});

test('a project sent to aliases pings once, in a shared channel, and never in a private inbox', async () => {
  const subject = '2nd Round Project – Jane Doe';
  // swe@ alone skips the routes, but Morgan still hears.
  const swe = await posted({ sentTo: 'swe@aycit.org', subject });
  assert.equal(swe.key, 'eng-inbox');
  assert.equal(swe.content, `<@${morgan}> 2nd round project mail.`);

  const both = await postAll({ sentTo: 'contact@aycit.org', cc: ['swe@aycit.org'], subject });
  assert.deepEqual(both.map((p) => [p.key, Boolean(p.content)]), [['eng-inbox', true], ['company-inbox', false]]);

  const owner = layout.people.find((p) => p.key === 'jordan').discordId;
  const jordan = await posted({ sentTo: 'jordan@aycit.org', subject });
  assert.equal(jordan.content, `<@${owner}>`, 'a private inbox pings its owner alone');
  assert.deepEqual(jordan.allowedMentions, { users: [owner] });
});

test('other routing rules, and unmatched mail uses the default channel', () => {
  assert.equal(route({ subject: 'Invoice #4411 from Vendor' }).channel, 'invoices-billing');
  assert.equal(route({ subject: 'Demo request' }).channel, 'company-inbox');
  assert.equal(route({ fromAddress: 'notify@railway.app', subject: 'Deploy succeeded' }).channel, 'bot-status');
  assert.equal(route({ fromAddress: 'someone@gmail.com', subject: 'Hello there' }), null);
});

test('email bodies keep their lines and quotes, redact SSNs, and escape markdown but not links', () => {
  const b = bodyOf('Hi **team**,\r\nmy SSN is 123-45-6789   \n\n\n\n> old quoted text\n# Not a heading\n[click](https://evil.example) or https://ok.example/a_b*c\nthanks');
  assert.ok(b.includes('\\*\\*team\\*\\*'));
  assert.ok(b.includes('redacted') && !b.includes('6789'));
  assert.ok(b.includes('\n> old quoted text'), 'quotes stay quotes');
  assert.ok(!b.includes('\n\n\n') && !b.includes('\r'), 'blank runs collapse');
  assert.ok(b.includes('\\# Not a heading'));
  assert.ok(b.includes('\\[click\\](https://evil.example)'), 'no disguised links');
  assert.ok(b.includes(' https://ok.example/a_b*c\n'), 'bare links stay clickable');
});

test('attachments are named for Discord and grouped within its limits', () => {
  const files = filesOf([
    { filename: 'cv.pdf', content: Buffer.alloc(5), contentType: 'application/pdf' },
    { filename: 'cv.pdf', content: Buffer.alloc(5), contentType: 'application/pdf' },
    { filename: 'email.txt', content: Buffer.alloc(5), contentType: 'text/plain' },
    { content: Buffer.alloc(5), contentType: 'image/png' },
    { filename: 'logo.png', content: Buffer.alloc(5), contentType: 'image/png', related: true },
  ]);
  assert.deepEqual(files.map((f) => f.name), ['cv.pdf', 'cv (2).pdf', 'email (2).txt', 'attachment-4.png']);

  assert.equal(uploadLimit(undefined), 10 * 1024 * 1024);
  assert.equal(uploadLimit({ premiumTier: 2 }), 50 * 1024 * 1024);
  const sized = (sizes) => sizes.map((size, i) => ({ name: `f${i}`, size }));
  const { groups, tooLarge } = batches(sized([...Array(12).fill(1), 101]), 100);
  assert.deepEqual(groups.map((g) => g.length), [10, 2]);
  assert.deepEqual(tooLarge.map((f) => f.name), ['f12']);
  assert.deepEqual(batches(sized([60, 60, 30]), 100).groups.map((g) => g.map((f) => f.size)), [[60], [60, 30]], 'a message stays within the limit');
});

test('a whole email is posted, and a long one comes with email.txt', async () => {
  const short = await posted({ sentTo: 'swe@aycit.org', body: 'Line one\nLine two' });
  assert.equal(short.embeds[0].description, 'Line one\nLine two');
  assert.deepEqual(short.files, []);

  const long = await posted({ sentTo: 'swe@aycit.org', body: 'All work and no play. '.repeat(400) });
  assert.ok(long.embeds[0].description.endsWith('*… the whole email is in email.txt*'));
  assert.ok(embedLength(long.embeds[0]) <= 6000 - 100, 'room left for Claimed by');
  assert.deepEqual(long.files, ['email.txt']);
  const [first] = await postAll({ sentTo: 'swe@aycit.org', body: 'All work and no play. '.repeat(400), raw: true });
  const txt = first.files[0].attachment.toString();
  assert.ok(txt.startsWith('From: Sender <sender@example.com>\nTo: swe@aycit.org\n'));
  assert.equal(txt.match(/All work/g).length, 400);
});

test('attachments upload with the post, ten to a message, and inline logos stay out', async () => {
  const two = await posted({ sentTo: 'swe@aycit.org', files: [{ name: 'cv.pdf', type: 'application/pdf' }, { name: 'photo.jpg', type: 'image/jpeg' }] });
  assert.deepEqual(two.files, ['cv.pdf', 'photo.jpg']);
  assert.equal(two.embeds[0].fields, undefined, 'no Attachments field when every file is here');

  const morgan = layout.people.find((p) => p.key === 'morgan').discordId;
  const many = await postAll({ sentTo: 'morgan@aycit.org', files: Array.from({ length: 12 }, (_, i) => ({ name: `page-${i + 1}.png`, type: 'image/png' })) });
  assert.deepEqual(many.map((m) => m.files.length), [10, 2]);
  assert.equal(many[0].content, `<@${morgan}>`);
  assert.deepEqual(many[1], { key: 'inbox-morgan', content: undefined, allowedMentions: { parse: [] }, buttons: [], files: ['page-11.png', 'page-12.png'], embeds: [] });

  const logo = await posted({ sentTo: 'swe@aycit.org', files: [{ name: 'report.pdf' }], related: [{ name: 'logo.png', cid: 'logo@x' }] });
  assert.deepEqual(logo.files, ['report.pdf']);
});

test('files too large for Discord get one download link each, shared by every channel', async () => {
  const shared = [];
  const bucket = {
    enabled: () => true,
    share: async (key, body, { name, days }) => {
      shared.push({ key, name, size: body.length, days });
      return `https://bucket.example/${name}?X-Amz-Signature=abc`;
    },
  };
  const big = { name: 'scan.pdf', size: 10 * 1024 * 1024 + 1, type: 'application/pdf' };
  const sent = await postAll({ sentTo: 'contact@aycit.org', cc: ['swe@aycit.org'], files: [big, { name: 'small.txt' }], bucket });
  assert.deepEqual(sent.map((m) => [m.key, m.files, m.embeds[0]?.title ?? null]), [
    ['eng-inbox', ['small.txt'], 'Hello'], ['eng-inbox', [], 'Large files'],
    ['company-inbox', ['small.txt'], 'Hello'], ['company-inbox', [], 'Large files'],
  ]);
  assert.equal(shared.length, 1, 'stored once');
  assert.match(shared[0].key, /^mail\/7\/[0-9a-f]{16}\/scan\.pdf$/);
  assert.equal(shared[0].days, 7);
  assert.equal(sent[0].embeds[0].fields.find((f) => f.name === 'Attachments').value, '1 too large for Discord, linked below');
  assert.match(sent[1].embeds[0].description, /^📎 \[scan\.pdf\]\(https:\/\/bucket\.example\/scan\.pdf\?X-Amz-Signature=abc\) · 10\.0 MB\n\nToo large for Discord\. The links expire <t:\d+:R>\.$/);

  // Without a bucket they're listed instead.
  const listed = await postAll({ sentTo: 'swe@aycit.org', files: [big] });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].embeds[0].fields.find((f) => f.name === 'Attachments').value,
    'scan.pdf (10.0 MB): too large for Discord. Ask whoever manages contact@aycit.org to forward it.');

  // A boosted server takes it directly.
  const boosted = await posted({ sentTo: 'swe@aycit.org', files: [big], guild: { premiumTier: 2 }, bucket });
  assert.deepEqual(boosted.files, ['scan.pdf']);
});

test('a patient enquiry keeps its body, files and Reply out of Discord', async () => {
  const p = await posted({
    sentTo: 'contact@aycit.org', subject: 'AYC IT enquiry - Maria Lopez', from: { address: 'contact@aycit.org', name: 'AYC IT Enquiries' },
    replyTo: { address: 'maria@example.com', name: 'Maria Lopez' },
    body: 'Audience:  Patient\nName:      Maria Lopez\n', files: [{ name: 'insurance-card.jpg', type: 'image/jpeg' }],
  });
  assert.equal(p.key, 'company-inbox');
  assert.deepEqual(p.files, []);
  assert.deepEqual(p.buttons, ['Claim']);
  assert.equal(p.embeds[0].title, 'Patient enquiry from aycit.org');
  assert.ok(!JSON.stringify(p.embeds).includes('Maria'));
  assert.equal(p.embeds[0].fields.find((f) => f.name === 'Attachments').value, '1, kept out of Discord');
});

// A ctx for sending mail: a fake SMTP transport, and channels whose visibility `sees(key)` decides.
function mailCtx({ db = fakeDb(), sentMail = [], posts = [], sees = () => true } = {}) {
  return {
    config, layout, db, mailTransport: { sendMail: async (m) => sentMail.push(m) },
    channel: async (key) => ({ send: async (m) => posts.push({ key, ...m }), permissionsFor: () => ({ has: () => sees(key) }) }),
  };
}

test('Reply sends from the channel\'s address, threads under the email, and is recorded', async () => {
  const db = fakeDb();
  const [email] = await postAll({
    sentTo: 'swe@aycit.org', subject: 'Question about the internship', replyTo: { address: 'jane@gmail.com', name: 'Jane Doe' },
    headers: 'References: <0@example.com>\r\n', db, raw: true,
  });
  const replyId = email.components[0].toJSON().components.find((b) => b.label === 'Reply').custom_id;
  const [, action, ...args] = replyId.split(':');
  assert.equal(action, 'reply');
  assert.equal(args[1], 'swe@aycit.org');

  const sentMail = [];
  const posts = [];
  const ctx = mailCtx({ db, sentMail, posts });
  let modal;
  await mail.component({ member: { id: '1' }, showModal: async (m) => { modal = m.toJSON(); } }, ctx, 'reply', args);
  assert.equal(modal.custom_id, `mail:replyform:${args.join(':')}`);
  assert.equal(modal.title, 'Reply as swe@aycit.org');

  const replies = [];
  const submit = (message) => ({
    fields: { getTextInputValue: () => message },
    member: { id: '1', displayName: 'Sam Park' }, user: { id: '1', username: 'sam', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
    message: { id: '999' },
    channel: { send: async (m) => posts.push({ key: 'eng-inbox', ...m }) },
    reply: async (r) => replies.push(r.content), deferReply: async () => {}, editReply: async (r) => replies.push(r),
  });

  await mail.component(submit('My SSN is 123-45-6789'), ctx, 'replyform', args);
  assert.equal(sentMail.length, 0, 'sensitive replies are not sent');
  assert.match(replies.pop(), /SSN/);

  await mail.component(submit('Thanks Jane, see you Monday.'), ctx, 'replyform', args);
  assert.equal(replies.pop(), 'Sent to jane@gmail.com.');
  assert.deepEqual(sentMail[0].envelope, { from: 'swe@aycit.org', to: ['jane@gmail.com'] });
  const out = await simpleParser(sentMail[0].raw);
  assert.equal(out.from.text, '"AYC IT Healthcare" <swe@aycit.org>');
  assert.equal(out.to.text, '"Jane Doe" <jane@gmail.com>');
  assert.equal(out.subject, 'Re: Question about the internship');
  assert.equal(out.inReplyTo, '<1@example.com>');
  assert.deepEqual(out.references, ['<0@example.com>', '<1@example.com>']);
  assert.equal(out.text.trim(), 'Thanks Jane, see you Monday.\n\n--\nSam Park\nAYC IT Healthcare');

  const record = posts.find((p) => p.key === 'eng-inbox');
  assert.equal(record.embeds[0].toJSON().author.name, '↩️ Sam Park replied as swe@aycit.org');
  assert.equal(record.reply.messageReference, '999');
  assert.ok(posts.some((p) => p.key === 'audit-log'));
});

test('claiming an email keeps its Reply button', async () => {
  const [email] = await postAll({ sentTo: 'swe@aycit.org', raw: true });
  // As discord.js hands the posted message back: rows of components with camelCase ids.
  const components = email.components.map((row) => ({ components: row.toJSON().components.map((c) => ({ customId: c.custom_id })) }));
  const replyId = components[0].components[1].customId;
  let update;
  await mail.component({
    message: { embeds: email.embeds, components }, user: { id: '1' }, member: { displayName: 'Sam' },
    update: async (u) => { update = u; },
  }, { config }, 'claim');
  const buttons = update.components[0].toJSON().components;
  assert.deepEqual(buttons.map((b) => b.label), ['Claimed by Sam', 'Reply']);
  assert.equal(buttons[1].custom_id, replyId);
});

test('a personal inbox replies in its owner\'s name, and the alias fallback uses the mailbox', () => {
  const original = { to: { name: '', address: 'a@b.com' }, subject: 'Re: Hi', messageId: null, references: [] };
  const morgan = layout.people.find((p) => p.key === 'morgan');
  const mine = composeReply(config.mail, { original, alias: 'morgan@aycit.org', person: morgan, signer: morgan.name, text: 'Hello' });
  assert.deepEqual(mine.from, { name: morgan.name, address: 'morgan@aycit.org' });
  assert.equal(mine.subject, 'Re: Hi');
  assert.equal(mine.inReplyTo, undefined);
  const fallback = composeReply({ ...config.mail, sendAsAlias: false }, { original, alias: 'swe@aycit.org', signer: 'Sam', text: 'Hello' });
  assert.deepEqual(fallback.from, { name: 'AYC IT Healthcare', address: 'contact@aycit.org' });
  assert.equal(fallback.replyTo, 'swe@aycit.org');
});

test('/email recipients: commas, semicolons or lines, with or without names', () => {
  assert.deepEqual(parseRecipients('Jane Doe <Jane@X.com>, bob@y.org; "Q, R" <q@z.io>\nnot-an-email, a@b'), {
    valid: [{ name: 'Jane Doe', address: 'jane@x.com' }, { name: '', address: 'bob@y.org' }, { name: 'Q, R', address: 'q@z.io' }],
    invalid: ['not-an-email', 'a@b'],
  });
  assert.deepEqual(parseRecipients(''), { valid: [], invalid: [] });
});

test('/email sends from a personal address for its owner only, and a shared one for whoever sees its inbox', async () => {
  process.env.SPACEMAIL_PASSWORD ||= 'test';
  const jordan = layout.people.find((p) => p.key === 'jordan');
  const run = async (from, member, sees) => {
    let shown = null;
    let replied = null;
    await mail.command({
      member, options: { getString: () => from },
      showModal: async (m) => { shown = m.toJSON(); }, reply: async (r) => { replied = r.content; },
    }, mailCtx({ sees }));
    return shown ? `modal: ${shown.title}` : replied;
  };
  assert.equal(await run('jordan@aycit.org', { id: jordan.discordId }), 'modal: Email from jordan@aycit.org');
  // The server owner can see Jordan's inbox, but it isn't theirs to send from.
  assert.equal(await run('jordan@aycit.org', { id: '42' }), 'Only Jordan Price can send from jordan@aycit.org.');
  assert.equal(await run('SWE@aycit.org', { id: '42' }, (key) => key === 'eng-inbox'), 'modal: Email from swe@aycit.org');
  assert.equal(await run('swe@aycit.org', { id: '42' }, () => false), 'Only people who can see #eng-inbox can send from swe@aycit.org.');
  assert.equal(await run('contact@aycit.org', { id: '42' }, (key) => key === 'company-inbox'), 'modal: Email from contact@aycit.org');
  assert.match(await run('ceo@gmail.com', { id: '42' }), /isn't one of our addresses/);

  let offered;
  await mail.autocomplete({
    member: { id: jordan.discordId }, options: { getFocused: () => '' }, respond: async (r) => { offered = r.map((o) => o.value); },
  }, mailCtx({ sees: (key) => key === 'eng-inbox' }));
  assert.deepEqual(offered, ['jordan@aycit.org', 'swe@aycit.org']);
});

test('/email sends the form with its attachments, then shows it in the inbox channel', async () => {
  const sentMail = [];
  const posts = [];
  const ctx = mailCtx({ sentMail, posts });
  const replies = [];
  const pdf = Buffer.from('%PDF-1.4 fake');
  const form = (values, files = []) => ({
    fields: {
      getTextInputValue: (id) => values[id] ?? '',
      getUploadedFiles: () => (files.length ? new Map(files.map((f, i) => [String(i), f])) : null),
    },
    member: { id: '42', displayName: 'Sam Park' }, user: { id: '42', username: 'sam', displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' },
    reply: async (r) => replies.push(r.content), deferReply: async () => {}, editReply: async (r) => replies.push(r),
  });
  const values = { to: 'Jane Doe <jane@x.com>, bob@y.org', cc: 'JANE@x.com, ops@y.org', subject: 'Project brief', message: 'Hi both,\nThe brief is attached.' };

  await mail.component(form({ ...values, to: 'jane@x.com, nope' }), ctx, 'composeform', ['swe@aycit.org']);
  assert.equal(sentMail.length, 0);
  assert.match(replies.pop(), /^nope: not an email address\.\nYour message, to try again:\n>>> Subject: Project brief\n\nHi both,/);

  const file = { name: 'brief.pdf', size: pdf.length, contentType: 'application/pdf', url: `data:application/pdf;base64,${pdf.toString('base64')}` };
  await mail.component(form(values, [file]), ctx, 'composeform', ['swe@aycit.org']);
  assert.equal(replies.pop(), 'Sent to jane@x.com, bob@y.org, ops@y.org.');
  assert.deepEqual(sentMail[0].envelope, { from: 'swe@aycit.org', to: ['jane@x.com', 'bob@y.org', 'ops@y.org'] });
  const out = await simpleParser(sentMail[0].raw);
  assert.equal(out.from.text, '"AYC IT Healthcare" <swe@aycit.org>');
  assert.equal(out.to.text, '"Jane Doe" <jane@x.com>, bob@y.org');
  assert.equal(out.cc.text, 'ops@y.org', 'Jane is in To already');
  assert.equal(out.subject, 'Project brief');
  assert.equal(out.text.trim(), 'Hi both,\nThe brief is attached.\n\n--\nSam Park\nAYC IT Healthcare');
  assert.deepEqual(out.attachments.map((a) => [a.filename, a.content.toString()]), [['brief.pdf', '%PDF-1.4 fake']]);

  const record = posts.find((p) => p.key === 'eng-inbox').embeds[0].toJSON();
  assert.equal(record.author.name, '📤 Sam Park emailed from swe@aycit.org');
  assert.equal(record.title, 'Project brief');
  assert.deepEqual(record.fields.map((f) => f.name), ['To', 'Cc', 'Attachments']);
  assert.ok(posts.some((p) => p.key === 'audit-log'));

  await mail.component(form({ ...values, message: 'Her SSN is 123-45-6789' }), ctx, 'composeform', ['swe@aycit.org']);
  assert.equal(sentMail.length, 1, 'sensitive mail is not sent');
  assert.match(replies.pop(), /SSN/);
});

test('sensitive-data patterns: SSNs and cards yes, phones and tracking numbers no', () => {
  assert.ok(containsSensitive('ssn 123-45-6789'));
  assert.ok(containsSensitive('ssn 123 45 6789'));
  assert.ok(containsSensitive('card 4111 1111 1111 1111'));
  assert.ok(containsSensitive('card 4111111111111111'));
  assert.ok(!containsSensitive('call (562) 555-0142 or +1 562 555 0142'));
  assert.ok(!containsSensitive('USPS 9400100000000000000000'));
  assert.ok(!containsSensitive('order A1042 zone 2, 90 minute window'));
  assert.equal(redactSensitive('a 123-45-6789 b'), 'a [redacted] b');
});

test('news: first run posts only the newest few, then only unseen items', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ guid: `g${i}`, title: `t${i}`, isoDate: new Date(2026, 9, i + 1).toISOString() }));
  const first = selectNew(items, new Set(), { firstRun: true, firstRunItems: 3, maxItemsPerPoll: 5 });
  assert.deepEqual(first.post.map((i) => i.guid), ['g7', 'g8', 'g9']);
  assert.equal(first.markSeen.length, 10);
  const seen = new Set(items.slice(0, 8).map((i) => i.guid));
  const next = selectNew(items, seen, { firstRun: false, firstRunItems: 3, maxItemsPerPoll: 5 });
  assert.deepEqual(next.post.map((i) => i.guid), ['g8', 'g9']);
});

test('news: CDATA wrappers are stripped from titles', () => {
  assert.equal(clean('<![CDATA[Cost-Plus Pricing Reshapes Pharmacy ]]>'), 'Cost-Plus Pricing Reshapes Pharmacy');
  assert.equal(clean('Plain title'), 'Plain title');
});

test('news: FDA recalls keep drugs and devices, drop food', () => {
  const fda = config.news.feeds.find((f) => f.name === 'FDA Recalls');
  const item = (title, contentSnippet = '') => ({ title, contentSnippet });
  assert.ok(wanted(fda, item('Nova Biomedical® Announces Global Medical Device Correction for StatStrip® Glucose Hospital Meter')));
  assert.ok(wanted(fda, item('Acme Pharma Recalls Metformin ER Tablets 500 mg Due to NDMA')));
  assert.ok(wanted(fda, item('Supplier Recalls Male Enhancement Capsules Due to Undeclared Sildenafil')));
  assert.ok(!wanted(fda, item('Stewart’s Shop Corp. Recalls Heavenly Medley Due to Possible Foreign Object', 'half-gallon ice cream')));
  assert.ok(!wanted(fda, item('EAK Distribution LLC Recalls Broccoli Seeds Because of Possible Health Risk', 'contaminated with Salmonella')));
  const news = config.news.feeds.find((f) => f.name === 'NCPA');
  assert.ok(wanted(news, item('Anything at all')), 'feeds without filters keep everything');
});

test('slash commands are unique and valid', () => {
  const all = [onboarding, requests, payroll, mail, news, audit, contracts, calendar, clients, backup, liaison, interviews, hours].flatMap((m) => m.commands);
  const names = all.map((c) => c.name);
  assert.deepEqual(names.sort(), [
    'backup', 'calendar', 'client', 'contract', 'email', 'hours', 'interviews', 'invite', 'it-ticket', 'liaison', 'offboard', 'payroll', 'report-incident', 'timesheet',
  ]);
  const described = (c) => [c, ...(c.options ?? []).flatMap(described)];
  for (const c of all.flatMap(described)) assert.ok(c.description.length <= 100, `${c.name}: description over 100`);
  for (const c of all) assert.ok((c.options ?? []).length <= 25, `${c.name}: too many options`);
});

test('/client is refused to people outside Finance, Leadership and Sales', async () => {
  let reply = null;
  const interaction = { member: {}, reply: (r) => { reply = r; }, options: { getSubcommand: () => 'list' } };
  await clients.command(interaction, { ...fakeCtx, isStaff: () => false });
  assert.match(reply.content, /Only Finance, Leadership and Sales/);
});

test('/interviews is refused to people outside HR and Leadership', async () => {
  let reply = null;
  const interaction = { member: {}, reply: (r) => { reply = r; }, options: { getSubcommand: () => 'week' } };
  await interviews.command(interaction, { ...fakeCtx, isStaff: () => false });
  assert.match(reply.content, /Only HR and Leadership/);
});

// A stand-in interaction that captures the modal a handler shows.
function fakeInteraction(extra = {}) {
  let shown = null;
  return {
    user: { id: '42' },
    member: { id: '42', displayName: 'Test', roles: { cache: new Map() } },
    options: { getSubcommand: () => 'submit' },
    commandName: 'timesheet',
    showModal: (m) => { shown = m.toJSON(); },
    reply: () => {},
    get shown() { return shown; },
    ...extra,
  };
}
const fakeCtx = { layout, config, isStaff: () => true, hasRole: () => true };

// A real database behind a fake thread, a form submission, and pressing a ticket's buttons.
function ticketHarness() {
  const db = openDb(':memory:');
  const added = [];
  const thread = {
    id: 'T1', url: 'https://discord.com/channels/1/T1', archived: false, sent: [],
    members: { add: async (id) => { added.push(id); } },
    setArchived: async (value) => { thread.archived = value; },
    send: async (m) => { thread.sent.push(m); return { id: 'M1' }; },
  };
  const ctx = {
    ...fakeCtx, db, isStaff: () => false,
    channel: async () => ({ threads: { create: async (o) => { thread.name = o.name; return thread; } } }),
  };
  const fields = {
    getTextInputValue: (id) => ({ summary: 'VPN will not connect', details: 'It times out after login.' })[id],
    getStringSelectValues: (id) => ({ category: ['Software or app access'], urgency: ['High'] })[id],
  };
  const submit = async (extra = {}) => {
    const replies = [];
    const respond = async (r) => { replies.push(typeof r === 'string' ? r : r.content); };
    await requests.component({
      fields, user: { id: 'emp1' }, member: { id: 'emp1', user: { username: 'emp' }, displayName: 'Emp' },
      deferReply: async () => {}, editReply: respond, reply: respond, ...extra,
    }, ctx, 'ticketform', []);
    return replies;
  };
  const press = async (action, member, id = 1) => {
    const out = { replies: [], edits: [] };
    await requests.component({
      member, user: { id: member.id }, channel: thread,
      message: { embeds: [thread.sent[0].embeds[0].toJSON()] },
      deferUpdate: async () => {}, editReply: async (r) => { out.edits.push(r); },
      reply: async (r) => { out.replies.push(r.content); },
    }, ctx, action, [String(id)]);
    return out;
  };
  return { db, ctx, thread, added, submit, press };
}
const handler = { id: layout.people.find((p) => p.key === 'morgan').discordId, displayName: 'Morgan' };
const reporter = { id: 'emp1', displayName: 'Emp' };
const stranger = { id: 'emp2', displayName: 'Other' };
const statusOf = (edit) => edit.embeds[0].toJSON().fields.find((f) => f.name === 'Status').value;
const ticketCount = (db) => db.prepare('SELECT COUNT(*) AS n FROM it_tickets').get().n;

test('an IT ticket opens a private thread with the employee and IT, and is numbered', async () => {
  const { db, thread, added, submit } = ticketHarness();
  assert.deepEqual(await submit(), [`IT-0001 is open: ${thread.url}`]);
  assert.equal(thread.name, 'IT-0001 · VPN will not connect');
  assert.deepEqual(added, ['emp1', handler.id]);
  const [card] = thread.sent;
  assert.equal(card.content, `<@emp1> <@${handler.id}>`);
  assert.deepEqual(card.allowedMentions, { users: ['emp1', handler.id] });
  const embed = card.embeds[0].toJSON();
  assert.equal(embed.title, '🎫 IT-0001: VPN will not connect');
  assert.equal(embed.fields.find((f) => f.name === 'Urgency').value, 'High');
  const row = db.prepare('SELECT * FROM it_tickets').get();
  assert.deepEqual([row.status, row.thread_id, row.category], ['open', 'T1', 'Software or app access']);
});

test('an IT ticket with an SSN is refused, and a failed thread leaves no ticket behind', async () => {
  const { db, ctx, submit } = ticketHarness();
  const [refusal] = await submit({ fields: {
    getTextInputValue: () => 'my ssn is 123-45-6789',
    getStringSelectValues: (id) => (id === 'category' ? ['Other'] : ['Low']),
  } });
  assert.match(refusal, /SSN or card number/);
  assert.equal(ticketCount(db), 0);

  ctx.channel = async () => { throw new Error('Discord is down'); };
  await assert.rejects(submit(), /Discord is down/);
  assert.equal(ticketCount(db), 0);
});

test('only IT can claim a ticket; IT or the person who opened it can resolve it', async () => {
  const { db, thread, submit, press } = ticketHarness();
  const statusRow = () => db.prepare('SELECT status, claimed_by FROM it_tickets').get();
  await submit();
  assert.match((await press('ticketclaim', reporter)).replies[0], /Only IT can claim/);
  assert.equal(statusRow().status, 'open');

  const claimed = await press('ticketclaim', handler);
  assert.equal(statusOf(claimed.edits[0]), `Claimed by <@${handler.id}>`);
  assert.equal(claimed.edits[0].components[0].toJSON().components[0].label, 'Claimed by Morgan');
  assert.deepEqual({ ...statusRow() }, { status: 'claimed', claimed_by: handler.id });

  assert.match((await press('ticketresolve', stranger)).replies[0], /Only IT or the person who opened/);
  assert.equal(thread.archived, false);

  const resolved = await press('ticketresolve', reporter);
  assert.equal(statusOf(resolved.edits[0]), 'Resolved by <@emp1>');
  assert.deepEqual(resolved.edits[0].components, [], 'the buttons go');
  assert.match(thread.sent.at(-1).content, /<@emp1> IT-0001 is resolved/);
  assert.equal(thread.archived, true);
  assert.equal(statusRow().status, 'resolved');

  assert.match((await press('ticketresolve', handler)).replies[0], /already resolved/);
  assert.match((await press('ticketclaim', handler)).replies[0], /already resolved/);
});

test('a ticket in an archived thread can still be claimed', async () => {
  const { thread, submit, press } = ticketHarness();
  await submit();
  thread.archived = true;
  const { edits } = await press('ticketclaim', handler);
  assert.equal(thread.archived, false);
  assert.equal(edits.length, 1);
});

test('/it-ticket and its button need onboarding, and both open the ticket form', async () => {
  const notOnboarded = { ...fakeCtx, isStaff: () => false };
  for (const run of [(i, c) => requests.command(i, c), (i, c) => requests.component(i, c, 'ticket', [])]) {
    let reply = null;
    const refused = fakeInteraction({ commandName: 'it-ticket', reply: (r) => { reply = r; } });
    await run(refused, notOnboarded);
    assert.match(reply.content, /Finish onboarding/);
    assert.equal(refused.shown, null);

    const allowed = fakeInteraction({ commandName: 'it-ticket' });
    await run(allowed, fakeCtx);
    assert.equal(allowed.shown.custom_id, 'requests:ticketform');
  }
  const incident = fakeInteraction({ commandName: 'report-incident' });
  await requests.command(incident, fakeCtx);
  assert.equal(incident.shown.custom_id, 'requests:incidentform');
});

test('a database from before the round column gets it and keeps its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ayc-db-'));
  const old = new Database(join(dir, 'ayc.db'));
  old.exec(`CREATE TABLE interviews (event_uuid TEXT PRIMARY KEY, start_time TEXT NOT NULL, end_time TEXT NOT NULL, applicant_name TEXT,
    applicant_email TEXT, interviewer TEXT NOT NULL, role TEXT, status TEXT NOT NULL DEFAULT 'active', message_id TEXT,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO interviews (event_uuid, start_time, end_time, interviewer) VALUES ('A1', 's', 'e', 'avery');`);
  old.close();
  for (let opened = 0; opened < 2; opened++) { // the second open must not add it again
    const db = openDb(dir);
    const row = db.prepare('SELECT * FROM interviews').get();
    assert.equal(row.interviewer, 'avery');
    assert.equal(row.round, null);
    db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

test('every modal builds within Discord limits', async () => {
  const cases = [
    [onboarding, 'agree'],
    [requests, 'document'],
    [requests, 'incident'],
    [requests, 'ticket'],
  ];
  for (const [mod, action] of cases) {
    const i = fakeInteraction();
    await mod.component(i, fakeCtx, action, []);
    assert.ok(i.shown, `${mod.name}:${action} showed a modal`);
    assert.ok(i.shown.components.length <= 5);
  }
  const t = fakeInteraction();
  await payroll.command(t, fakeCtx);
  assert.equal(t.shown.custom_id, 'payroll:timesheet');
});

test('content placeholders all point at real channels and roles', () => {
  const channels = new Set(layout.categories.flatMap((c) => c.channels.map((ch) => ch.key)));
  const roles = new Set(layout.roles.map((r) => r.key));
  const dir = new URL('../config/content/', import.meta.url);
  for (const file of readdirSync(dir)) {
    const text = readFileSync(new URL(file, dir), 'utf8');
    for (const [, key] of text.matchAll(/\{#([a-z0-9-]+)\}/g)) assert.ok(channels.has(key), `${file}: {#${key}}`);
    for (const [, key] of text.matchAll(/\{@([a-z0-9-]+)\}/g)) assert.ok(roles.has(key), `${file}: {@${key}}`);
  }
});
