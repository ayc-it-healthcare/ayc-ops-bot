// npm run contracts:preview
// Renders every contract the bot can send to contracts-preview/*.pdf (git-ignored) for review,
// with blanks where the person's details go, plus the HR Lead package for Jordan Price.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cfg from '../../config/contracts.config.js';
import { timezone } from '../../config/bot.config.js';
import { buildContracts } from '../lib/contracts.js';
import { renderContractPdf } from '../lib/contract-pdf.js';
import { todayIn } from '../lib/schedule.js';

const out = fileURLToPath(new URL('../../contracts-preview/', import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const today = todayIn(timezone);
const safe = (s) => s.replace(/[<>:"/\\|?*]+/g, '-');
let n = 0;
async function save(name, doc) {
  n += 1;
  const pdf = await renderContractPdf({ ...doc, number: null, issuedAt: null });
  writeFileSync(join(out, safe(`${String(n).padStart(2, '0')} ${name}.pdf`)), pdf);
  console.log(`  ${String(n).padStart(2, '0')} ${name}.pdf  (${Math.round(pdf.length / 1024)} KB, sha256 ${doc.sha256.slice(0, 12)})`);
}

console.log('Founder agreements');
for (const o of cfg.officers) {
  const [doc] = buildContracts({ choice: `founder:${o.key}`, blank: true, today });
  await save(`Founder - ${o.name} (${o.title})`, doc);
}

console.log('Role contracts (blank)');
for (const r of cfg.roles) {
  const [doc] = buildContracts({ choice: `role:${r.key}`, blank: true, today });
  await save(`${cfg.departments[r.department].label} - ${r.level} - ${r.title}`, doc);
}

console.log('HR Lead package: Jordan Price');
const jordan = buildContracts({ choice: 'role:hr-lead', legalName: 'Jordan Price', equityPercent: 4, startDate: today, today, poolAllocated: 0 });
await save('Jordan Price - HR Lead agreement', jordan[0]);
await save('Jordan Price - Equity grant (4%)', jordan[1]);

console.log(`\nWrote ${n} PDFs to contracts-preview/`);
