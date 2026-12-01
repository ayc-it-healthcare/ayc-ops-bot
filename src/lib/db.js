import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

// On Railway, DATA_DIR=/data is a mounted volume so state survives redeploys.
export function openDb(dir = process.env.DATA_DIR || './data') {
  if (dir !== ':memory:') mkdirSync(dir, { recursive: true });
  const db = new Database(dir === ':memory:' ? ':memory:' : join(dir, 'ayc.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    CREATE TABLE IF NOT EXISTS onboarding_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT,
      title TEXT NOT NULL,
      start_date TEXT NOT NULL,
      department TEXT NOT NULL,
      policy_accepted_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | denied | left | offboarded
      member_type TEXT,                       -- employee | contractor
      approval_message_id TEXT,
      decided_by TEXT,
      decided_at TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS onboarding_user ON onboarding_requests (user_id, status);

    CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY,
      created_by TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT,
      used_by TEXT,
      used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS timesheets (
      user_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      regular_hours REAL NOT NULL,
      overtime_hours REAL NOT NULL,
      pto_hours REAL NOT NULL,
      notes TEXT,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, period_start)
    );

    CREATE TABLE IF NOT EXISTS feed_items (
      feed_url TEXT NOT NULL,
      item_id TEXT NOT NULL,
      seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (feed_url, item_id)
    );

    CREATE TABLE IF NOT EXISTS sent_reminders (key TEXT PRIMARY KEY, sent_at TEXT NOT NULL DEFAULT (datetime('now')));

    -- Contracts signed through /contract. body is the exact text that was hashed and signed.
    CREATE TABLE IF NOT EXISTS contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,                  -- founder | team | intern | equity
      template TEXT NOT NULL,              -- founder:ceo, hr-lead, equity, ...
      version TEXT NOT NULL,
      title TEXT NOT NULL,
      member_id TEXT NOT NULL,
      legal_name TEXT NOT NULL,
      fields TEXT NOT NULL,                -- JSON: what /contract send was given
      body TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      equity_percent REAL,                 -- equity grants only
      parent_id INTEGER,                   -- an equity grant's team agreement
      status TEXT NOT NULL DEFAULT 'sent', -- sent | signed | executed | void
      sent_by TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      thread_id TEXT,
      message_id TEXT,
      member_signature TEXT,               -- JSON { name, userId, username, at, consent }
      company_signature TEXT,              -- JSON { name, title, officer, userId, username, at, consent }
      executed_at TEXT,
      archive_message_id TEXT,
      pdf BLOB,                            -- the executed PDF
      void_reason TEXT,
      voided_by TEXT
    );
    CREATE INDEX IF NOT EXISTS contracts_member ON contracts (member_id, status);

    -- Which Discord account is which managing member. Set when a founder signs their founder
    -- agreement; countersigning for the Company requires it.
    CREATE TABLE IF NOT EXISTS officer_accounts (
      officer TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      contract_id INTEGER NOT NULL,
      linked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Client tracker (/client). Business details only: never patient information.
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      address TEXT,
      services TEXT,
      price_usd REAL,
      status TEXT NOT NULL DEFAULT 'confirmed', -- confirmed | signed | building | live | ended
      secured_by TEXT,
      maintenance_usd REAL,                     -- monthly fee
      maintenance_start TEXT,                   -- first maintenance month, YYYY-MM-DD
      maintenance_min_months INTEGER,           -- lock-in
      maintenance_free_months INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS client_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients (id),
      label TEXT,
      due_date TEXT NOT NULL,
      amount_usd REAL NOT NULL,
      paid_at TEXT,
      recorded_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS client_payments_due ON client_payments (paid_at, due_date);

    -- Interviews booked on Calendly and who takes each (src/modules/interviews.js).
    CREATE TABLE IF NOT EXISTS interviews (
      event_uuid TEXT PRIMARY KEY,           -- Calendly scheduled event
      start_time TEXT NOT NULL,              -- ISO, UTC
      end_time TEXT NOT NULL,
      applicant_name TEXT,
      applicant_email TEXT,
      interviewer TEXT NOT NULL,             -- a people key from server.config.js
      role TEXT,                             -- what they applied for, from Wellfound
      status TEXT NOT NULL DEFAULT 'active', -- active | canceled
      message_id TEXT,                       -- the post in #interviews
      assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
      round TEXT                             -- a laterRounds label; NULL for first-round
    );

    -- IT tickets (/it-ticket). The conversation itself is the private thread.
    CREATE TABLE IF NOT EXISTS it_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL,
      urgency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',   -- open | claimed | resolved
      claimed_by TEXT,
      thread_id TEXT,
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Applicants named in Wellfound emails to contact@ (src/lib/wellfound.js).
    CREATE TABLE IF NOT EXISTS applicants (
      name TEXT NOT NULL COLLATE NOCASE,
      email TEXT,                            -- when they wrote from their own address
      role TEXT NOT NULL COLLATE NOCASE,     -- e.g. Data Science Intern
      seen_at TEXT NOT NULL,                 -- latest email about them, ISO
      UNIQUE (name, role)
    );

    -- Weekly hours check-in (src/modules/hours.js). week_start is the week's Monday, YYYY-MM-DD.
    CREATE TABLE IF NOT EXISTS hour_logs (
      user_id TEXT NOT NULL,
      week_start TEXT NOT NULL,
      display_name TEXT NOT NULL,
      hours REAL NOT NULL,
      tasks TEXT NOT NULL,
      blockers TEXT,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, week_start)
    );
    -- Who was asked each week: HR's follow-up list, and how a restart avoids a second DM.
    CREATE TABLE IF NOT EXISTS hour_prompts (
      user_id TEXT NOT NULL,
      week_start TEXT NOT NULL,
      display_name TEXT NOT NULL,
      dm_ok INTEGER NOT NULL,                -- 0 = their DMs are closed
      sent_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, week_start)
    );
  `);

  // CREATE TABLE IF NOT EXISTS leaves an existing table alone, so a database from before a column
  // was added gets it here.
  if (!db.pragma('table_info(interviews)').some((c) => c.name === 'round')) db.exec('ALTER TABLE interviews ADD COLUMN round TEXT');

  const getKv = db.prepare('SELECT value FROM kv WHERE key = ?');
  const setKv = db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.kv = {
    get: (key) => {
      const row = getKv.get(key);
      return row ? JSON.parse(row.value) : undefined;
    },
    set: (key, value) => setKv.run(key, JSON.stringify(value)),
  };

  // Returns true the first time a key is claimed, false after. Keeps reminders from repeating.
  const claim = db.prepare('INSERT OR IGNORE INTO sent_reminders (key) VALUES (?)');
  db.once = (key) => claim.run(key).changes === 1;
  return db;
}
