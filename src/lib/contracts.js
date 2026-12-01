import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import * as defaultConfig from '../../config/contracts.config.js';
import { addDays } from './schedule.js';

const TEMPLATE_DIR = new URL('../../config/contracts/', import.meta.url);

// A problem with what someone typed into /contract send; the message is shown to them.
export class ContractInputError extends Error {}
const fail = (msg) => { throw new ContractInputError(msg); };

export const contractNo = (id) => `AYC-C-${String(id).padStart(4, '0')}`;
export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const BLANK = '____________________';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
export function longDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

// 4 -> "4.0", 0.5 -> "0.5", 0.083333 -> "0.0833"
export function pct(n) {
  const s = Number(n).toFixed(4).replace(/0+$/, '');
  return s.endsWith('.') ? `${s}0` : s;
}
const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const round4 = (n) => Math.round(n * 10_000) / 10_000;

// Typed signatures must match the legal name on the contract, ignoring case, accents and spacing.
export const normalizeName = (s) => (s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const namesMatch = (typed, legal) => normalizeName(typed) !== '' && normalizeName(typed) === normalizeName(legal);

// ── Template rendering ─────────────────────────────────────────────────────
// Line-based: {{var}}, {{list var}} on its own line, and {{#if var}} / {{else}} / {{/if}}
// blocks (nestable) on their own lines. Unknown variables are an error, so a typo in a
// template can never reach a signer as "{{titel}}".
export function renderTemplate(text, vars) {
  const out = [];
  const stack = []; // each entry: is this branch active?
  const active = () => stack.every(Boolean);
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^\{\{#if (\w+)\}\}$/))) {
      if (!(m[1] in vars)) throw new Error(`Template uses unknown variable "${m[1]}"`);
      stack.push(Boolean(vars[m[1]]));
      continue;
    }
    if (line === '{{else}}') {
      if (!stack.length) throw new Error('{{else}} without {{#if}}');
      stack.push(!stack.pop());
      continue;
    }
    if (line === '{{/if}}') {
      if (!stack.length) throw new Error('{{/if}} without {{#if}}');
      stack.pop();
      continue;
    }
    if (!active()) continue;
    if ((m = line.match(/^\{\{list (\w+)\}\}$/))) {
      const list = vars[m[1]];
      if (!Array.isArray(list)) throw new Error(`Template list "${m[1]}" is not a list`);
      for (const item of list) out.push(`- ${item}`, '');
      continue;
    }
    out.push(raw.replace(/\{\{(\w+)\}\}/g, (_, k) => {
      if (!(k in vars)) throw new Error(`Template uses unknown variable "${k}"`);
      return String(vars[k]);
    }));
  }
  if (stack.length) throw new Error('Unclosed {{#if}}');
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function readTemplate(kind, cfg = defaultConfig) {
  return readFileSync(new URL(cfg.templates[kind].file, TEMPLATE_DIR), 'utf8');
}

// ── What can be sent ───────────────────────────────────────────────────────
// /contract send choices: the 12 role contracts, the 3 founder agreements, and a standalone
// equity grant (for someone who already has an agreement).
export function contractChoices(cfg = defaultConfig) {
  return [
    ...cfg.officers.map((o) => ({ name: `Founder: ${o.name} (${o.title})`, value: `founder:${o.key}` })),
    ...cfg.roles.map((r) => ({ name: `${cfg.departments[r.department].label}: ${r.title} (${r.level})`, value: `role:${r.key}` })),
    { name: 'Equity grant only (from the 8% pool)', value: 'equity' },
  ];
}

// Resolve a choice value to { kind, role?, officer? }.
export function resolveChoice(value, cfg = defaultConfig) {
  const [type, key] = value.split(':');
  if (type === 'founder') {
    const officer = cfg.officers.find((o) => o.key === key);
    return officer ? { kind: 'founder', officer } : null;
  }
  if (type === 'role') {
    const role = cfg.roles.find((r) => r.key === key);
    return role ? { kind: role.kind, role } : null;
  }
  if (type === 'equity') return { kind: 'equity' };
  return null;
}

// ── Building a contract ────────────────────────────────────────────────────
// input: { choice, legalName, startDate, today, equityPercent, vestingMonths, cliffMonths,
//          endDate, hoursPerWeek, mentor, school, location, priorInventions, threshold,
//          relatedTitle, poolAllocated }
// Returns one or two documents ({ kind, templateKey, version, title, legalName, equityPercent,
// body, sha256, fields }); a team role with equity returns its agreement and its equity grant.
// `blank: true` fills person-specific details with lines, for printable previews.
export function buildContracts(input, cfg = defaultConfig) {
  const choice = resolveChoice(input.choice, cfg) ?? fail('Unknown contract type.');
  const { company, defaults } = cfg;
  const blank = Boolean(input.blank);
  const today = input.today;
  const startDate = input.startDate || today;
  if (!blank && !isDate(startDate)) fail('Start date must look like 2026-10-19.');
  const show = (ymd) => (blank ? BLANK : longDate(ymd));
  const text = (s, max = 500) => {
    const v = (s ?? '').trim().replace(/\s+/g, ' ');
    if (v.length > max) fail(`Keep text fields under ${max} characters.`);
    return v;
  };

  const common = {
    companyName: company.legalName,
    companyEntity: company.entity,
    companyEmail: company.email,
    county: company.county,
    operatingAgreementDate: company.operatingAgreementDate,
    effectiveDate: show(startDate),
    priorInventions: blank ? BLANK : (text(input.priorInventions) || 'None'),
  };
  const legalName = choice.kind === 'founder' ? choice.officer.name : (blank ? BLANK : text(input.legalName, 100));
  if (!legalName) fail('Add their full legal name (legal_name).');
  if (!blank && legalName.split(' ').length < 2) fail('Use their full legal name, first and last.');

  const doc = (kind, vars, extra = {}) => {
    const t = cfg.templates[kind];
    const body = renderTemplate(readTemplate(kind, cfg), { ...common, legalName, ...vars });
    return {
      kind, templateKey: extra.templateKey ?? kind, version: t.version, title: extra.title ?? t.title,
      legalName, equityPercent: extra.equityPercent ?? null, body, sha256: sha256(body),
      fields: { ...input, blank: undefined, legalName, startDate, ...extra.fields },
    };
  };

  if (choice.kind === 'founder') {
    const o = choice.officer;
    return [doc('founder', {
      titles: o.titles, interest: pct(o.interest), sections: o.sections, duties: o.duties,
    }, { templateKey: `founder:${o.key}`, title: `${cfg.templates.founder.title}: ${o.title}`, fields: { officer: o.key } })];
  }

  const equityDoc = (relatedTitle) => {
    const equity = Number(input.equityPercent);
    if (!blank) {
      if (!(equity > 0)) fail('Add the equity grant as a percentage (equity_percent), for example 4 for 4%.');
      if (round4(equity) !== equity) fail('Use at most 4 decimal places for equity_percent.');
    }
    const allocated = round4((input.poolAllocated ?? 0) + (equity || 0));
    if (!blank && allocated > company.equityPoolPercent) {
      fail(`That would exceed the ${pct(company.equityPoolPercent)}% employee pool: ${pct(input.poolAllocated ?? 0)}% is already allocated or pending, so at most ${pct(company.equityPoolPercent - (input.poolAllocated ?? 0))}% is left.`);
    }
    const vestingMonths = input.vestingMonths ?? defaults.vestingMonths;
    const cliffMonths = vestingMonths === 0 ? 0 : (input.cliffMonths ?? defaults.cliffMonths);
    if (!Number.isInteger(vestingMonths) || vestingMonths < 0 || vestingMonths > 120) fail('vesting_months must be 0 (fully vested) to 120.');
    if (!Number.isInteger(cliffMonths) || cliffMonths < 0 || cliffMonths >= Math.max(vestingMonths, 1)) {
      if (vestingMonths !== 0) fail('cliff_months must be less than vesting_months.');
    }
    const threshold = Number(input.threshold ?? 0);
    if (!(threshold >= 0)) fail('threshold must be zero or more.');
    const cliffShare = vestingMonths ? (equity * cliffMonths) / vestingMonths : 0;
    const monthly = vestingMonths ? (equity - cliffShare) / (vestingMonths - cliffMonths) : 0;
    return doc('equity', {
      relatedTitle,
      equityPercent: blank && !equity ? '____' : pct(equity),
      isVesting: vestingMonths > 0,
      hasCliff: cliffMonths > 0,
      vestingMonths, cliffMonths,
      cliffPercent: pct(cliffShare),
      monthlyPercent: pct(monthly),
      vestingStartDate: show(startDate),
      threshold: usd(threshold),
      poolAllocated: pct(allocated),
      poolRemaining: pct(company.equityPoolPercent - allocated),
      repurchaseDays: defaults.repurchaseDays,
    }, { equityPercent: equity || null, fields: { vestingMonths, cliffMonths, threshold } });
  };

  if (choice.kind === 'equity') {
    const related = text(input.relatedTitle, 80);
    if (!blank && !related) fail('Add their job title (title) for the equity grant.');
    return [equityDoc(related || BLANK)];
  }

  const { role } = choice;
  const dept = cfg.departments[role.department];
  const base = {
    title: role.title,
    titleUpper: role.title.toUpperCase(),
    department: dept.label,
    startDate: show(startDate),
  };

  if (role.kind === 'team') {
    const hours = input.hoursPerWeek ?? defaults.teamHoursPerWeek;
    if (!Number.isInteger(hours) || hours < 1 || hours > 40) fail('hours_per_week must be 1 to 40.');
    const isLead = role.level === 'Lead';
    const agreement = doc('team', {
      ...base,
      level: role.level,
      isLead,
      isHrLead: isLead && role.department === 'hr',
      reportsTo: isLead ? dept.reportsTo : dept.lead,
      location: text(input.location, 100) || defaults.location,
      hoursPerWeek: hours,
      duties: role.duties,
      equityPercent: blank && !input.equityPercent ? '____' : pct(Number(input.equityPercent) || 0),
    }, { templateKey: role.key, title: `${cfg.templates.team.title}: ${role.title}`, fields: { role: role.key, hoursPerWeek: hours } });
    return [agreement, equityDoc(role.title)];
  }

  // Intern
  const endDate = input.endDate || addDays(startDate, defaults.internWeeks * 7 - 1);
  if (!blank) {
    if (!isDate(endDate)) fail('End date must look like 2027-01-15.');
    if (endDate <= startDate) fail('End date must be after the start date.');
    if (addDays(startDate, 366) < endDate) fail('Internships are limited to one year; use a shorter end date.');
  }
  const hours = input.hoursPerWeek ?? defaults.internHoursPerWeek;
  if (!Number.isInteger(hours) || hours < 1 || hours > 40) fail('hours_per_week must be 1 to 40.');
  return [doc('intern', {
    ...base,
    endDate: show(endDate),
    hoursPerWeek: hours,
    mentor: text(input.mentor, 80) || `the Company's ${dept.lead}`,
    school: blank ? '' : text(input.school, 100),
    learning: role.learning,
  }, { templateKey: role.key, title: `${cfg.templates.intern.title}: ${role.title}`, fields: { role: role.key, endDate, hoursPerWeek: hours } })];
}

// ── Signing rules ──────────────────────────────────────────────────────────
// Who may sign for the Company. officer: the countersigner's officer entry (or undefined).
// Returns an error message, or null when they may countersign.
export function countersignProblem(contract, officer, userId) {
  if (!officer) return 'Only the CEO, CFO or COO can sign for the Company, after signing their own founder agreement here.';
  if (userId === contract.member_id) return "You can't sign both sides of the same agreement.";
  if (contract.kind === 'equity' && !officer.grantsEquity) {
    return 'Only the CEO can sign equity grants (Operating Agreement §2.4).';
  }
  return null;
}

// What the signature block says the Company signer must be.
export function companySignerLabel(kind, cfg = defaultConfig) {
  if (kind === 'equity') {
    const ceo = cfg.officers.find((o) => o.grantsEquity);
    return { name: ceo.name, title: ceo.title };
  }
  return { name: null, title: 'Managing Member (Chief Executive Officer, Chief Financial Officer or Chief Operating Officer)' };
}

export const partyLabel = { founder: 'FOUNDER', team: 'TEAM MEMBER', intern: 'INTERN', equity: 'RECIPIENT' };

// Sum of equity in the pool that is granted or on its way (sent or signed but not void).
export function poolAllocated(db) {
  const row = db.prepare("SELECT COALESCE(SUM(equity_percent), 0) AS total FROM contracts WHERE kind = 'equity' AND status IN ('sent', 'signed', 'executed')").get();
  return round4(row.total);
}

// Catch config mistakes at startup.
export function validateContracts(cfg, layout) {
  const problems = [];
  const roleKeys = new Set(layout.roles.map((r) => r.key));
  const channelKeys = new Set(layout.categories.flatMap((c) => c.channels.map((ch) => ch.key)));
  for (const [kind, t] of Object.entries(cfg.templates)) {
    if (!existsSync(new URL(t.file, TEMPLATE_DIR))) problems.push(`contracts: template file missing for ${kind}: ${t.file}`);
  }
  for (const r of cfg.roles) {
    if (!cfg.departments[r.department]) problems.push(`contracts: role ${r.key} has unknown department ${r.department}`);
    if (!roleKeys.has(r.department)) problems.push(`contracts: department ${r.department} is not a Discord role`);
    if (r.kind === 'team' && !r.duties?.length) problems.push(`contracts: role ${r.key} has no duties`);
    if (r.kind === 'intern' && !r.learning?.length) problems.push(`contracts: role ${r.key} has no learning plan`);
  }
  for (const ch of Object.values(cfg.channels)) {
    if (!channelKeys.has(ch)) problems.push(`contracts: channel ${ch} is not in server.config.js`);
  }
  if (cfg.officers.filter((o) => o.grantsEquity).length !== 1) problems.push('contracts: exactly one officer must have grantsEquity');
  if (contractChoices(cfg).length > 25) problems.push('contracts: more than 25 contract choices (Discord limit)');
  return problems;
}
