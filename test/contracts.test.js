import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as layout from '../config/server.config.js';
import * as cfg from '../config/contracts.config.js';
import * as config from '../config/bot.config.js';
import {
  ContractInputError, buildContracts, contractChoices, countersignProblem, namesMatch, pct,
  poolAllocated, renderTemplate, sha256, validateContracts,
} from '../src/lib/contracts.js';
import { renderContractPdf } from '../src/lib/contract-pdf.js';
import { openDb } from '../src/lib/db.js';
import contracts from '../src/modules/contracts.js';

const today = '2026-10-06';
const build = (input) => buildContracts({ today, ...input });

test('contracts config is valid against the server layout', () => {
  assert.deepEqual(validateContracts(cfg, layout), []);
  assert.equal(cfg.roles.length, 12, '4 departments x Lead, Staff, Intern');
  for (const dept of ['eng', 'datasci', 'research', 'hr']) {
    assert.deepEqual(cfg.roles.filter((r) => r.department === dept).map((r) => r.level), ['Lead', 'Staff', 'Intern']);
  }
  assert.equal(contractChoices().length, 16);
});

test('every contract renders with no leftover placeholders', () => {
  const inputs = [
    ...cfg.officers.map((o) => ({ choice: `founder:${o.key}` })),
    ...cfg.roles.map((r) => ({ choice: `role:${r.key}`, legalName: 'Test Person', equityPercent: r.kind === 'team' ? 0.5 : undefined })),
    { choice: 'equity', legalName: 'Test Person', equityPercent: 1, relatedTitle: 'Advisor' },
  ];
  for (const input of inputs) {
    for (const blank of [false, true]) {
      for (const doc of build({ ...input, blank })) {
        assert.ok(!/\{\{|\}\}|undefined|NaN/.test(doc.body), `${input.choice} blank=${blank}`);
        assert.equal(doc.sha256, sha256(doc.body));
        assert.match(doc.body, /\[\[signatures\]\]/);
        if (doc.kind !== 'equity') assert.match(doc.body, /Labor Code Section 2870/);
      }
    }
  }
});

test("Jordan's HR Lead package: agreement plus a 4% equity grant signed by the CEO", () => {
  const [agreement, grant] = build({ choice: 'role:hr-lead', legalName: 'Jordan Price', equityPercent: 4, startDate: today, poolAllocated: 0 });
  assert.equal(agreement.kind, 'team');
  assert.match(agreement.body, /Jordan Price \("Team Member"\)/);
  assert.match(agreement.body, /as Human Resources Lead in the Company's Human Resources department/);
  assert.match(agreement.body, /equity interest of 4\.0% in the Company/);
  assert.match(agreement.body, /As Human Resources Lead, Team Member runs the Human Resources department/);
  assert.doesNotMatch(agreement.body, /in coordination with the Human Resources Lead/, 'HR Lead is not told to coordinate with herself');
  assert.match(agreement.body, /Legal rights are not waived/);

  assert.equal(grant.kind, 'equity');
  assert.equal(grant.equityPercent, 4);
  assert.match(grant.body, /Percentage Interest of 4\.0%/);
  assert.match(grant.body, /On that anniversary, 1\.0% vests/);
  assert.match(grant.body, /approximately 0\.0833% on the same day/);
  assert.match(grant.body, /4\.0% of the 8\.0% Future Employee Equity Pool has been allocated and 4\.0% remains/);
  assert.match(grant.body, /Distribution Threshold of \$0\.00/);
});

test('founder agreements use the Operating Agreement facts', () => {
  const [ceo] = build({ choice: 'founder:ceo' });
  assert.match(ceo.body, /Avery Ellis \("Founder"\)/);
  assert.match(ceo.body, /37\.5% Percentage Interest/);
  assert.match(ceo.body, /Sections 3\.2, 3\.6 and 3\.7/);
  const [cfo] = build({ choice: 'founder:cfo', priorInventions: 'A personal chess engine' });
  assert.match(cfo.body, /Morgan Hale/);
  assert.match(cfo.body, /25\.0% Percentage Interest/);
  assert.match(cfo.body, /Chief Financial Officer, Chief Technology Officer and Chief Marketing Officer/);
  assert.match(cfo.body, /not assign the inventions or works listed here.*A personal chess engine/);
});

test('equity grants respect the 8% pool, vesting rules and input checks', () => {
  const err = (input, re) => assert.throws(() => build(input), (e) => e instanceof ContractInputError && re.test(e.message));
  err({ choice: 'role:eng-lead', legalName: 'A B', equityPercent: 5, poolAllocated: 4 }, /exceed the 8\.0% employee pool.*at most 4\.0% is left/);
  err({ choice: 'role:eng-lead', legalName: 'A B' }, /equity_percent/);
  err({ choice: 'role:eng-lead', legalName: 'Cher', equityPercent: 1 }, /first and last/);
  err({ choice: 'role:eng-lead', legalName: 'A B', equityPercent: 1, vestingMonths: 12, cliffMonths: 12 }, /cliff_months/);
  err({ choice: 'role:eng-intern', legalName: 'A B', startDate: '2026-02-30' }, /Start date/);
  err({ choice: 'role:eng-intern', legalName: 'A B', endDate: '2026-10-01' }, /after the start/);
  assert.doesNotThrow(() => build({ choice: 'role:eng-lead', legalName: 'A B', equityPercent: 4, poolAllocated: 4 }));

  const [, vested] = build({ choice: 'role:data-staff', legalName: 'A B', equityPercent: 0.25, vestingMonths: 0 });
  assert.match(vested.body, /fully vested on the Grant Date/);
  assert.doesNotMatch(vested.body, /Change of Control/);
  const [, noCliff] = build({ choice: 'role:data-staff', legalName: 'A B', equityPercent: 0.24, vestingMonths: 24, cliffMonths: 0 });
  assert.match(noCliff.body, /equal monthly installments of approximately 0\.01%/);
});

test('internships default to 12 weeks, unpaid, with no equity', () => {
  const [doc] = build({ choice: 'role:research-intern', legalName: 'Tobi Ade', startDate: '2026-10-12', school: 'Cal State Fullerton' });
  assert.equal(doc.kind, 'intern');
  assert.equal(doc.fields.endDate, '2027-01-03');
  assert.match(doc.body, /from October 12, 2026 through January 3, 2027/);
  assert.match(doc.body, /Healthcare Research Intern/);
  assert.match(doc.body, /formal education at Cal State Fullerton/);
  assert.match(doc.body, /the Internship is unpaid/);
  assert.match(doc.body, /mentor is the Company's Research Lead/);
});

test('template engine: nested ifs, lists, and unknown variables fail loudly', () => {
  const t = '{{#if a}}\nA {{x}}\n{{#if b}}\nB\n{{else}}\nnot B\n{{/if}}\n{{/if}}\n{{list items}}';
  assert.equal(renderTemplate(t, { a: true, b: false, x: 1, items: ['one'] }), 'A 1\nnot B\n- one');
  assert.throws(() => renderTemplate('{{nope}}', {}), /unknown variable/);
  assert.throws(() => renderTemplate('{{#if a}}\nx', { a: 1 }), /Unclosed/);
});

test('typed signatures must match the legal name', () => {
  assert.ok(namesMatch('jordan  price', 'Jordan Price'));
  assert.ok(namesMatch('Riley Santos Vega', 'Riley Santos-Vega'));
  assert.ok(!namesMatch('Jordan', 'Jordan Price'));
  assert.ok(!namesMatch('', 'Jordan Price'));
  assert.equal(pct(4), '4.0');
  assert.equal(pct(0.083333), '0.0833');
});

test('countersigning: managing members only, CEO-only for equity, never your own', () => {
  const ceo = cfg.officers.find((o) => o.key === 'ceo');
  const cfo = cfg.officers.find((o) => o.key === 'cfo');
  const team = { kind: 'team', member_id: 'jordan' };
  const equity = { kind: 'equity', member_id: 'jordan' };
  const founderCfo = { kind: 'founder', member_id: 'morgan' };
  assert.equal(countersignProblem(team, cfo, 'morgan'), null);
  assert.match(countersignProblem(team, undefined, 'hr-staff'), /Only the CEO, CFO or COO/);
  assert.match(countersignProblem(equity, cfo, 'morgan'), /Only the CEO/);
  assert.equal(countersignProblem(equity, ceo, 'destiny'), null);
  assert.match(countersignProblem(founderCfo, cfo, 'morgan'), /both sides/);
  assert.equal(countersignProblem(founderCfo, ceo, 'destiny'), null);
});

test('pool usage counts sent, signed and executed grants, not void ones', () => {
  const db = openDb(':memory:');
  const add = (status, pctValue) => db.prepare(`INSERT INTO contracts (kind, template, version, title, member_id, legal_name, fields, body, sha256, equity_percent, status, sent_by, sent_at)
    VALUES ('equity', 'equity', 'v', 't', 'm', 'n', '{}', 'b', 'h', ?, ?, 's', 'now')`).run(pctValue, status);
  add('executed', 4); add('sent', 0.5); add('signed', 0.25); add('void', 2);
  assert.equal(poolAllocated(db), 4.75);
  db.close();
});

test('PDFs render unsigned and fully executed, with a signature certificate', async () => {
  const [agreement] = build({ choice: 'role:hr-lead', legalName: 'Jordan Price', equityPercent: 4 });
  const base = { ...agreement, number: 'AYC-C-0004', issuedAt: '2026-10-06T17:00:00Z', issuedBy: 'morgan' };
  const unsigned = await renderContractPdf(base, { timezone: config.timezone });
  const signed = await renderContractPdf({
    ...base,
    memberSignature: { name: 'Jordan Price', userId: '1', username: 'jordan', at: '2026-10-07T16:00:00Z', consent: 'x' },
    companySignature: { name: 'Morgan Hale', title: 'Chief Financial Officer', userId: '2', username: 'morgan', at: '2026-10-07T17:30:00Z', consent: 'y' },
  }, { timezone: config.timezone });
  for (const pdf of [unsigned, signed]) assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const pages = (pdf) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  assert.equal(pages(signed), pages(unsigned) + 1, 'executed copy adds the certificate page');
});

test('sign and countersign buttons open valid modals for the right people', async () => {
  const db = openDb(':memory:');
  const [doc] = build({ choice: 'role:eng-intern', legalName: 'Robin Qi' });
  const { lastInsertRowid: id } = db.prepare(`INSERT INTO contracts (kind, template, version, title, member_id, legal_name, fields, body, sha256, sent_by, sent_at)
    VALUES (?, ?, ?, ?, '42', ?, '{}', ?, ?, 'hr', 'now')`).run(doc.kind, doc.templateKey, doc.version, doc.title, doc.legalName, doc.body, doc.sha256);
  const ctx = { db, guild: { ownerId: 'owner', id: 'g' }, hasRole: () => false, config };
  const interaction = (userId) => {
    const i = { user: { id: userId }, member: { id: userId }, shown: null, replied: null };
    i.showModal = (m) => { i.shown = m.toJSON(); };
    i.reply = (r) => { i.replied = r; };
    return i;
  };

  const other = interaction('7');
  await contracts.component(other, ctx, 'sign', [String(id)]);
  assert.equal(other.shown, null);
  assert.match(other.replied.content, /Only <@42> can sign/);

  const signer = interaction('42');
  await contracts.component(signer, ctx, 'sign', [String(id)]);
  assert.equal(signer.shown.custom_id, `contracts:signform:${id}`);
  assert.equal(signer.shown.components.length, 2);

  db.prepare("UPDATE contracts SET status = 'signed' WHERE id = ?").run(id);
  const stranger = interaction('9');
  await contracts.component(stranger, ctx, 'countersign', [String(id)]);
  assert.match(stranger.replied.content, /Only the CEO, CFO or COO/);
  db.prepare("INSERT INTO officer_accounts (officer, user_id, contract_id) VALUES ('coo', '9', 1)").run();
  const coo = interaction('9');
  await contracts.component(coo, ctx, 'countersign', [String(id)]);
  assert.equal(coo.shown.custom_id, `contracts:countersignform:${id}`);
  db.close();
});
