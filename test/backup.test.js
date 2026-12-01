import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '../src/lib/db.js';
import { makeBackup, pruneList } from '../src/modules/backup.js';

test('pruning keeps the newest backups and ignores other files', () => {
  const files = ['ayc-2026-10-01.db', 'ayc-2026-10-03.db', 'notes.txt', 'ayc-2026-10-02.db', 'ayc.db'];
  assert.deepEqual(pruneList(files, 2), ['ayc-2026-10-01.db']);
  assert.deepEqual(pruneList(files, 7), []);
});

test('a backup is a readable copy, and old copies are pruned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ayc-backup-'));
  try {
    const db = openDb(dir);
    db.prepare("INSERT INTO clients (name, created_by) VALUES ('Sample Health Pharmacy', 'test')").run();
    const backups = join(dir, 'backups');
    for (const d of ['2026-10-10', '2026-10-11', '2026-10-12']) {
      await makeBackup(db, backups, d, 7);
    }
    writeFileSync(join(backups, 'ayc-2026-10-01.db'), 'old');
    const { file, bytes } = await makeBackup(db, backups, '2026-10-13', 3);
    assert.ok(bytes > 0);
    assert.deepEqual(readdirSync(backups).sort(), ['ayc-2026-10-11.db', 'ayc-2026-10-12.db', 'ayc-2026-10-13.db']);
    const copy = new Database(file, { readonly: true });
    assert.equal(copy.prepare('SELECT name FROM clients').get().name, 'Sample Health Pharmacy');
    copy.close();
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
