// Client tracker logic (/client): maintenance invoice dates, payment reminders, seeding.
import { daysBetween } from './schedule.js';

export const STATUSES = ['confirmed', 'signed', 'building', 'live', 'ended'];

export const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;

// Whole months later, keeping the day of the month (or the month's last day if it's shorter).
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// Maintenance invoices dated between `from` and `to`, inclusive. Month 1 starts on
// maintenance_start; the first maintenance_free_months are free (no invoice); months up to
// maintenance_min_months are inside the lock-in.
export function maintenanceInvoices(client, from, to) {
  if (!client.maintenance_start || !client.maintenance_usd || client.status === 'ended') return [];
  const out = [];
  for (let i = 0; i < 1200; i++) {
    const date = addMonths(client.maintenance_start, i);
    if (date > to) break;
    if (i < (client.maintenance_free_months ?? 0) || date < from) continue;
    out.push({ date, month: i + 1, amount: client.maintenance_usd, lockedIn: i < (client.maintenance_min_months ?? 0) });
  }
  return out;
}

// Unpaid installments to flag today: 3 days ahead, on the day, and once a week late.
export function paymentReminders(payments, today) {
  const out = [];
  for (const p of payments) {
    if (p.paid_at) continue;
    const daysLeft = daysBetween(today, p.due_date);
    const kind = daysLeft === 3 ? 'soon' : daysLeft === 0 ? 'today' : daysLeft === -7 ? 'overdue' : null;
    if (kind) out.push({ payment: p, kind });
  }
  return out;
}

// Insert config.clients.seed entries whose name isn't taken yet. Returns how many were added.
export function seedClients(db, seed = []) {
  const insert = db.prepare(`INSERT OR IGNORE INTO clients (name, address, services, price_usd, status, secured_by, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'seed')`);
  let added = 0;
  for (const c of seed) {
    added += insert.run(c.name, c.address ?? null, c.services ?? null, c.priceUsd ?? null, c.status ?? 'confirmed', c.securedBy ?? null, c.notes ?? null).changes;
  }
  return added;
}
