import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as botConfig from '../config/bot.config.js';
import { addMonths, maintenanceInvoices, paymentReminders, seedClients, usd } from '../src/lib/clients.js';
import { openDb } from '../src/lib/db.js';
import { dailyCheck, invoiceText } from '../src/modules/clients.js';

test('adding months keeps the day, or uses the month\'s last day', () => {
  assert.equal(addMonths('2026-11-15', 2), '2027-01-15');
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2026-12-01', 0), '2026-12-01');
});

test('maintenance: free months get no invoice, the lock-in is marked, ended clients stop', () => {
  const client = { name: 'Sample', status: 'live', maintenance_start: '2026-12-01', maintenance_usd: 250, maintenance_min_months: 6, maintenance_free_months: 1 };
  const inv = maintenanceInvoices(client, '2026-11-01', '2027-06-30');
  assert.deepEqual(inv.map((i) => i.date), ['2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01']);
  assert.deepEqual(inv.map((i) => i.month), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(inv.map((i) => i.lockedIn), [true, true, true, true, true, false]);
  assert.deepEqual(maintenanceInvoices(client, '2027-03-01', '2027-03-01').map((i) => i.date), ['2027-03-01'], 'one day');
  assert.deepEqual(maintenanceInvoices({ ...client, status: 'ended' }, '2026-11-01', '2027-06-30'), []);
  assert.deepEqual(maintenanceInvoices({ ...client, maintenance_start: null }, '2026-11-01', '2027-06-30'), []);
  assert.equal(invoiceText(client, inv[0]), '🧾 Invoice **Sample** $250 for January 2027 maintenance, month 2 of the 6-month minimum.');
});

test('payment reminders: 3 days ahead, on the day, a week late; paid ones never', () => {
  const p = (id, due_date, paid_at = null) => ({ id, due_date, paid_at, amount_usd: 2500 });
  const r = paymentReminders([p(1, '2026-11-18'), p(2, '2026-11-15'), p(3, '2026-11-08'), p(4, '2026-11-15', '2026-11-14'), p(5, '2026-11-16')], '2026-11-15');
  assert.deepEqual(r.map((x) => `${x.payment.id}:${x.kind}`), ['1:soon', '2:today', '3:overdue']);
});

test('money formatting', () => {
  assert.equal(usd(10000), '$10,000');
  assert.equal(usd(2500.5), '$2,500.50');
});

test('the Sample Health seed is added once', () => {
  const db = openDb(':memory:');
  assert.equal(seedClients(db, botConfig.clients.seed), 1);
  assert.equal(seedClients(db, botConfig.clients.seed), 0, 'a restart adds nothing');
  const c = db.prepare('SELECT * FROM clients WHERE name = ? COLLATE NOCASE').get('sample health pharmacy');
  assert.equal(c.price_usd, 10000);
  assert.equal(c.address, '100 Example Blvd, Anytown, CA 90000');
  assert.equal(c.status, 'confirmed');
});

test('daily check reminds Finance about installments and maintenance, once each', async () => {
  const db = openDb(':memory:');
  seedClients(db, botConfig.clients.seed);
  const { id } = db.prepare('SELECT id FROM clients').get();
  db.prepare('INSERT INTO client_payments (client_id, label, due_date, amount_usd) VALUES (?, ?, ?, ?)').run(id, 'Installment 1 of 4', '2026-12-01', 2500);
  db.prepare("UPDATE clients SET maintenance_usd = 250, maintenance_start = '2026-11-01', maintenance_min_months = 6, maintenance_free_months = 1 WHERE id = ?").run(id);
  const sent = [];
  const ctx = {
    db, config: { ...botConfig, timezone: 'America/Los_Angeles' },
    ids: { role: () => '333', channel: () => '444' },
    channel: async () => ({ send: async (m) => { sent.push(m.content); } }),
  };
  await dailyCheck(ctx, '2026-11-01'); // first maintenance month is free
  assert.deepEqual(sent, []);
  await dailyCheck(ctx, '2026-12-01');
  await dailyCheck(ctx, '2026-12-01'); // restart
  assert.equal(sent.length, 2);
  assert.ok(sent.every((s) => s.startsWith('<@&333> 🧾')));
  assert.ok(sent.some((s) => s.includes('Installment 1 of 4') && s.includes('/client paid payment:1')));
  assert.ok(sent.some((s) => s.includes('$250 for December 2026 maintenance, month 2 of the 6-month minimum')));
  db.prepare("UPDATE client_payments SET paid_at = '2026-12-02'").run();
  await dailyCheck(ctx, '2026-12-08');
  assert.equal(sent.length, 2, 'paid on time, so no overdue notice');
});
