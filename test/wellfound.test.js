import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interviews } from '../config/bot.config.js';
import { openDb } from '../src/lib/db.js';
import { matchApplicant, parseWellfound, recordWellfound, trackFor } from '../src/lib/wellfound.js';

test('Wellfound emails: new applications, accepted outreach and Next Steps replies name the role', () => {
  assert.deepEqual(parseWellfound({
    subject: 'Kai Bennett is interested in Software Engineer Intern at ayc it healthcare', fromAddress: 'talent@wellfound.com', fromName: 'Wellfound',
  }), { name: 'Kai Bennett', role: 'Software Engineer Intern' });

  assert.deepEqual(parseWellfound({
    subject: 'Quinn and ayc it healthcare', fromAddress: 'no-reply@remail.wellfound.com', fromName: 'Quinn Taylor via Wellfound',
    text: '🙌 You matched with Quinn\nYou reached out to Quinn Taylor 2 minutes ago and they responded with interest in ayc it healthcare.\n'
      + 'AYC IT Healthcare 2 minutes ago\nDear Quinn,\nThank you for your interest in the Data Science Intern position at AYC IT Healthcare and for taking the time',
  }), { name: 'Quinn Taylor', role: 'Data Science Intern' });

  assert.deepEqual(parseWellfound({
    subject: 'Re: Next Steps – Data Science Intern Application | AYC IT Healthcare', fromAddress: 'dbrooks@example.edu', fromName: 'Dana Brooks',
  }), { name: 'Dana Brooks', email: 'dbrooks@example.edu', role: 'Data Science Intern' });

  // A conversation reply without our outreach in it says nothing about the role.
  assert.equal(parseWellfound({
    subject: 'Re: Rowan and ayc it healthcare', fromAddress: 'conversation-1234567_abcdef@remail.wellfound.com', fromName: 'Rowan Hart via Wellfound Match',
    text: 'Thank you for clarifying. I’m currently only available for a summer internship in 2027.',
  }), null);
  // Look-alikes from outside Wellfound, and our own Next Steps emails, don't count.
  assert.equal(parseWellfound({ subject: 'Bob is interested in Data Science Intern at ayc it healthcare', fromAddress: 'bob@gmail.com' }), null);
  assert.equal(parseWellfound({ subject: 'Next Steps – Data Science Intern Application | AYC IT Healthcare', fromAddress: 'contact@aycit.org', fromName: 'AYC' }), null);
  assert.equal(parseWellfound({ subject: 'Hello', fromAddress: 'someone@example.com' }), null);
});

test('recorded applicants keep one row per name and role, gaining an email once known', () => {
  const db = openDb(':memory:');
  recordWellfound(db, { subject: 'Dana Brooks is interested in Data Science Intern at ayc it healthcare', fromAddress: 'talent@wellfound.com', date: new Date('2026-10-10') });
  recordWellfound(db, { subject: 'Re: Next Steps – Data Science Intern Application | AYC IT Healthcare', fromAddress: 'dbrooks@example.edu', fromName: 'Dana Brooks', date: new Date('2026-10-20') });
  recordWellfound(db, { subject: 'dana brooks is interested in Data Science Intern at ayc it healthcare', fromAddress: 'talent@wellfound.com', date: new Date('2026-10-01') });
  const rows = db.prepare('SELECT * FROM applicants').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, 'dbrooks@example.edu');
  assert.equal(rows[0].seen_at, '2026-10-20T00:00:00.000Z', 'an older email does not roll it back');
  assert.equal(recordWellfound({ prepare: () => { throw new Error('disk full'); } }, { subject: 'A B is interested in X Intern at ayc it healthcare', fromAddress: 'talent@wellfound.com' }), null, 'never throws');
});

test('Calendly invitees match Wellfound applicants despite middle names, initials and first-name-only bookings', () => {
  const at = (d) => `2026-10-${d}T00:00:00.000Z`;
  const rows = [
    { name: 'Evan Moss Stone', role: 'Data Science Intern', email: null, seen_at: at(20) },
    { name: 'Sage Rivers', role: 'Software Engineer Intern', email: null, seen_at: at(20) },
    { name: 'Drew Grant', role: 'Data Science Intern', email: null, seen_at: at(20) },
    { name: 'Dana Brooks', role: 'Data Science Intern', email: 'dbrooks@example.edu', seen_at: at(20) },
    { name: 'Sam Park', role: 'Software Engineer Intern', email: null, seen_at: at(20) },
    { name: 'Sam Lee', role: 'Healthcare Intern', email: null, seen_at: at(20) },
    { name: 'José Núñez', role: 'Healthcare Research Intern', email: null, seen_at: at(20) },
    { name: 'Quinn Taylor', role: 'Software Engineer Intern', email: null, seen_at: at(1) },
    { name: 'Quinn Taylor', role: 'Data Science Intern', email: null, seen_at: at(22) },
  ];
  const role = (invitee) => matchApplicant(rows, invitee)?.role ?? null;
  assert.equal(matchApplicant(rows, { name: 'Evan Stone' }).name, 'Evan Moss Stone');
  assert.equal(matchApplicant(rows, { name: 'Sage' }).name, 'Sage Rivers');
  assert.equal(matchApplicant(rows, { name: 'Drew S Grant' }).name, 'Drew Grant');
  assert.equal(matchApplicant(rows, { name: 'D. B.', email: 'dbrooks@example.edu' }).name, 'Dana Brooks', 'email first');
  assert.equal(matchApplicant(rows, { name: 'jose nunez' }).name, 'José Núñez');
  assert.equal(role({ name: 'Quinn Taylor' }), 'Data Science Intern', 'the latest role for someone who applied twice');
  assert.equal(role({ name: 'Sam' }), null, 'two Sams: ambiguous');
  assert.equal(role({ name: 'Nobody Here' }), null);
  assert.equal(role({ name: '' }), null);
});

test('roles map to the track leads in config order', () => {
  const lead = (r) => trackFor(r, interviews.tracks)?.person ?? null;
  assert.equal(lead('Data Science Intern'), 'avery');
  assert.equal(lead('Software Engineer Intern'), 'morgan');
  assert.equal(lead('Software Engineering Internship'), 'morgan');
  assert.equal(lead('Healthcare Research Intern'), 'riley');
  assert.equal(lead('Healthcare Intern'), 'riley');
  assert.equal(lead('Marketing Intern'), null);
  assert.equal(lead(null), null);
});
