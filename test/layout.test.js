import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import * as layout from '../config/server.config.js';
import * as botConfig from '../config/bot.config.js';
import { effectivePermissions, has } from '../src/lib/permissions.js';
import { buildDesired, requiredBotPermissions, validateBotConfig, validateLayout } from '../src/setup/layout.js';
import { planLayout } from '../src/setup/plan.js';

const desired = buildDesired(layout);
const rolePerms = Object.fromEntries(desired.roles.map((r) => [r.key, r.permissions]));
const allChannels = desired.channels.map((c) => c.key);

const perms = (memberRoles, channelKey, person) => {
  const ch = desired.channels.find((c) => c.key === channelKey);
  assert.ok(ch, `no channel ${channelKey}`);
  return effectivePermissions({ everyone: desired.everyonePermissions, rolePerms, overwrites: ch.overwrites, memberRoles, person });
};
const visible = (memberRoles, person) => allChannels.filter((k) => has(perms(memberRoles, k, person), P.ViewChannel));
const inCategory = (...cats) => desired.channels.filter((c) => cats.includes(c.parentKey)).map((c) => c.key);

test('config is valid', () => {
  assert.deepEqual(validateLayout(layout), []);
  assert.deepEqual(validateBotConfig(botConfig, layout), []);
});

test('interview settings must point at real people and channels', () => {
  const interviews = { ...botConfig.interviews, channel: 'nope', interviewers: [{ person: 'nobody', when2meet: 'X' }], syncHour: 24 };
  assert.deepEqual(validateBotConfig({ ...botConfig, interviews }, layout), [
    'interviews.channel: unknown channel "nope"',
    'interviews.interviewers: unknown person "nobody"',
    'interviews.syncHour must be 0-23',
  ]);
});

test('ticket, alert and later-round settings must point at real people and channels', () => {
  const broken = {
    ...botConfig,
    tickets: { channel: 'nope', handlers: ['nobody'] },
    mail: { ...botConfig.mail, alerts: [{ person: 'nobody' }] },
    interviews: { ...botConfig.interviews, laterRounds: [{ label: 'Round 2', person: 'nobody' }] },
  };
  assert.deepEqual(validateBotConfig(broken, layout), [
    'mail.alerts: unknown person "nobody"',
    'interviews.laterRounds Round 2: unknown person "nobody"',
    'tickets.channel: unknown channel "nope"',
    'tickets.handlers: unknown person "nobody"',
  ]);
  const nobody = { ...botConfig, tickets: { channel: 'it-tickets', handlers: [] } };
  assert.deepEqual(validateBotConfig(nobody, layout), ['tickets.handlers: list at least one']);
});

test('#it-tickets: staff and employees reply in their own thread; each handler can reach every ticket', () => {
  for (const roles of [['employee'], ['contractor'], ['employee', 'hr'], ['employee', 'leadership']]) {
    const p = perms(roles, 'it-tickets');
    assert.ok(has(p, P.ViewChannel) && has(p, P.SendMessagesInThreads), roles.join());
    assert.ok(!has(p, P.SendMessages), `${roles}: no top-level posts`);
    assert.ok(!has(p, P.ManageThreads), `${roles}: can't open other people's tickets`);
  }
  for (const person of botConfig.tickets.handlers) assert.ok(has(perms(['employee'], 'it-tickets', person), P.ManageThreads), person);
});

test('a member with no roles (or Pending) sees only START HERE, read-only', () => {
  for (const roles of [[], ['pending']]) {
    assert.deepEqual(visible(roles), inCategory('start'));
    for (const k of inCategory('start')) assert.ok(!has(perms(roles, k), P.SendMessages), k);
  }
});

test('Employee sees company areas but not team-only, department or admin channels', () => {
  const seen = new Set(visible(['employee']));
  for (const k of ['general', 'announcements', 'industry-news', 'drug-recalls', 'payroll-announcements',
    'finance-help', 'hr-help', 'time-off-requests', 'employee-handbook', 'document-requests', 'incident-reports', 'all-hands']) {
    assert.ok(seen.has(k), `employee should see #${k}`);
  }
  for (const k of ['company-inbox', 'integrations', 'bot-status', 'finance-team', 'payroll-processing', 'timesheets',
    'taxes', 'invoices-billing', 'hr-team', 'onboarding-approvals', 'audit-log', 'leadership-chat', 'dispatch',
    'eng-general', 'compliance-team']) {
    assert.ok(!seen.has(k), `employee should NOT see #${k}`);
  }
  assert.ok(!has(perms(['employee'], 'announcements'), P.SendMessages));
  assert.ok(has(perms(['employee'], 'general'), P.SendMessages));
  assert.ok(!has(perms(['employee'], 'industry-news'), P.SendMessages));
  assert.ok(has(perms(['employee'], 'industry-news'), P.CreatePublicThreads), 'feeds allow discussion threads');
});

test('department roles open their own category only', () => {
  const depts = { eng: 'eng', datasci: 'datasci', research: 'research', ops: 'ops', sales: 'sales', compliance: 'compliance' };
  for (const [role, cat] of Object.entries(depts)) {
    const seen = new Set(visible(['employee', role]));
    for (const k of inCategory(cat)) assert.ok(seen.has(k), `${role} should see ${k}`);
    for (const other of Object.values(depts).filter((c) => c !== cat)) {
      for (const k of inCategory(other).filter((x) => x !== 'incident-reports')) {
        assert.ok(!seen.has(k), `${role} should NOT see ${k}`);
      }
    }
  }
  assert.ok(visible(['employee', 'sales']).includes('company-inbox'));
});

test('Contractor gets company channels but no payroll, HR or documents', () => {
  const seen = new Set(visible(['contractor']));
  assert.ok(seen.has('general'));
  for (const k of [...inCategory('payroll', 'hr', 'docs')]) assert.ok(!seen.has(k), `contractor should NOT see #${k}`);
  assert.ok(seen.has('incident-reports'), 'anyone can report an incident');
});

test('Finance sees payroll and tax channels; HR sees HR channels', () => {
  for (const k of inCategory('payroll')) assert.ok(visible(['employee', 'finance']).includes(k), k);
  for (const k of inCategory('hr')) assert.ok(visible(['employee', 'hr']).includes(k), k);
  assert.ok(!visible(['employee', 'finance']).includes('hr-team'));
  assert.ok(!visible(['employee', 'hr']).includes('taxes'));
});

test("Leadership, Admin and the bot see everything except other people's inboxes", () => {
  const shared = allChannels.filter((k) => !inCategory('inboxes').includes(k));
  assert.deepEqual(visible(['leadership']), shared);
  assert.deepEqual(visible(['admin']), shared);
  const botView = (k) => effectivePermissions({
    everyone: desired.everyonePermissions, rolePerms: { bot: requiredBotPermissions(layout) },
    overwrites: desired.channels.find((c) => c.key === k).overwrites, memberRoles: ['bot'],
  });
  for (const k of allChannels) {
    assert.ok(has(botView(k), P.ViewChannel) && has(botView(k), P.SendMessages), `bot in ${k}`);
  }
});

test('private request threads: employees reply only, staff see every thread', () => {
  const emp = perms(['employee'], 'document-requests');
  assert.ok(has(emp, P.SendMessagesInThreads));
  assert.ok(!has(emp, P.SendMessages) && !has(emp, P.CreatePrivateThreads));
  assert.ok(has(perms(['employee', 'hr'], 'document-requests'), P.ManageThreads));
  assert.ok(has(perms(['employee', 'finance'], 'document-requests'), P.ManageThreads));
  assert.ok(has(perms(['employee', 'compliance'], 'incident-reports'), P.ManageThreads));
  assert.ok(!has(perms(['employee'], 'incident-reports'), P.ManageThreads));
});

test('contract channels: signers reply in private threads, records are read-only', () => {
  const emp = perms(['employee'], 'contract-signing');
  assert.ok(has(emp, P.ViewChannel) && has(emp, P.SendMessagesInThreads));
  assert.ok(!has(emp, P.SendMessages) && !has(emp, P.CreatePrivateThreads) && !has(emp, P.ManageThreads));
  assert.ok(has(perms(['employee', 'hr'], 'contract-signing'), P.ManageThreads), 'HR sees every signing thread');
  for (const k of ['contracts-archive', 'founder-agreements']) assert.ok(!visible(['employee']).includes(k), `employee should NOT see #${k}`);
  assert.ok(!visible(['contractor']).includes('contract-signing'));
  const hrArchive = perms(['employee', 'hr'], 'contracts-archive');
  assert.ok(has(hrArchive, P.ViewChannel) && !has(hrArchive, P.SendMessages) && !has(hrArchive, P.ManageMessages));
  assert.ok(!visible(['employee', 'hr']).includes('founder-agreements'), 'HR does not see founder agreements');
  assert.ok(has(perms(['employee', 'leadership'], 'founder-agreements'), P.ManageThreads), 'founders see every founder thread');
});

test('liaison channels: Liaisons write there, other members and departments never see them', () => {
  const liaisonChannels = inCategory('liaison');
  assert.deepEqual(liaisonChannels, ['liaison-sync', 'eng-ds-bridge', 'eng-research-bridge', 'ds-research-bridge', 'handoff-log']);
  for (const k of liaisonChannels) {
    assert.ok(has(perms(['employee', 'eng', 'liaison'], k), P.SendMessages), `liaison should be able to post in #${k}`);
    for (const roles of [['employee'], ['contractor'], ['employee', 'eng'], ['employee', 'datasci'], ['employee', 'research'], ['employee', 'hr']]) {
      assert.ok(!visible(roles).includes(k), `${roles.join('+')} should NOT see #${k}`);
    }
  }
  assert.ok(has(perms(['employee', 'liaison'], 'handoff-log'), P.CreatePublicThreads), 'liaisons can open handoff posts');
  assert.ok(visible(['employee', 'liaison']).includes('general'), 'liaison is an add-on, not a replacement');
});

test('each personal inbox is seen by its owner only, whatever roles anyone holds', () => {
  const everyRole = desired.roles.map((r) => r.key);
  assert.deepEqual(inCategory('inboxes'), layout.people.map((p) => `inbox-${p.key}`));
  for (const p of layout.people) {
    const k = `inbox-${p.key}`;
    const own = perms(['employee'], k, p.key);
    assert.ok(has(own, P.ViewChannel) && has(own, P.ManageMessages), `${p.key} manages #${k}`);
    assert.ok(!visible(everyRole).includes(k), `roles alone never open #${k}`);
    for (const other of layout.people.filter((q) => q !== p)) {
      assert.ok(!visible(everyRole, other.key).includes(k), `${other.key} should NOT see #${k}`);
    }
  }
});

test('department inboxes: the department reads and claims, nobody else sees them', () => {
  const boxes = { eng: 'eng-inbox', datasci: 'ds-inbox', research: 'research-inbox' };
  for (const [role, k] of Object.entries(boxes)) {
    const p = perms(['employee', role], k);
    assert.ok(has(p, P.ViewChannel) && has(p, P.SendMessagesInThreads) && !has(p, P.SendMessages), `${role} in #${k}`);
    for (const other of Object.keys(boxes).filter((r) => r !== role)) {
      assert.ok(!visible(['employee', other]).includes(k), `${other} should NOT see #${k}`);
    }
    assert.ok(!visible(['employee']).includes(k));
  }
});

test('#backups: Admin manages, Leadership reads, nobody else sees it', () => {
  const lead = perms(['leadership'], 'backups');
  assert.ok(has(lead, P.ViewChannel) && !has(lead, P.SendMessages));
  for (const roles of [['employee'], ['employee', 'finance'], ['employee', 'hr'], ['employee', 'compliance'], ['contractor']]) {
    assert.ok(!visible(roles).includes('backups'), `${roles.join('+')} should NOT see #backups`);
  }
});

test('only Owner/Admin/Leadership/HR can create invites; nobody gets Administrator', () => {
  for (const r of desired.roles) {
    const can = has(desired.everyonePermissions | r.permissions, P.CreateInstantInvite);
    assert.equal(can, ['admin', 'leadership', 'hr'].includes(r.key), r.key);
    assert.ok(!has(r.permissions, P.Administrator), r.key);
  }
  assert.ok(!has(requiredBotPermissions(layout), P.Administrator));
});

// ---- planLayout

function emptySnapshot() {
  return {
    everyone: { id: '1', permissions: 0n }, botRoleId: '2', botRolePosition: 100,
    roles: [{ id: '2', name: 'AYC Bot', color: 0, hoist: false, mentionable: false, permissions: 0n, position: 100, managed: true }],
    channels: [],
  };
}

// A server that already matches the config exactly.
function matchingSnapshot() {
  const snap = emptySnapshot();
  snap.everyone.permissions = desired.everyonePermissions;
  let next = 1000;
  const id = () => String(next++);
  const roleIds = {};
  desired.roles.forEach((r, i) => {
    roleIds[r.key] = id();
    snap.roles.push({ id: roleIds[r.key], ...r, position: desired.roles.length - i });
  });
  const personId = (k) => desired.people.find((p) => `@${p.key}` === k)?.id;
  const keyToId = (k) => (k === 'everyone' ? '1' : k === 'bot' ? '2' : roleIds[k] ?? personId(k));
  const ows = (o) => Object.entries(o).map(([k, v]) => ({
    id: keyToId(k), type: k.startsWith('@') ? OverwriteType.Member : OverwriteType.Role, ...v,
  }));
  const catIds = {};
  desired.categories.forEach((c, i) => {
    catIds[c.key] = id();
    snap.channels.push({ id: catIds[c.key], name: c.name, type: ChannelType.GuildCategory, parentId: null, topic: null, position: i, overwrites: ows(c.overwrites) });
  });
  for (const cat of desired.categories) {
    desired.channels.filter((c) => c.parentKey === cat.key).forEach((c, i) => {
      snap.channels.push({ id: id(), name: c.name, type: c.type, parentId: catIds[cat.key], topic: c.topic, position: i, overwrites: ows(c.overwrites) });
    });
  }
  return snap;
}

test('empty server: creates every role, category and channel', () => {
  const plan = planLayout(desired, emptySnapshot());
  const count = (kind) => plan.actions.filter((a) => a.kind === kind).length;
  assert.equal(count('createRole'), desired.roles.length);
  assert.equal(count('createCategory'), desired.categories.length);
  assert.equal(count('createChannel'), desired.channels.length);
  assert.equal(count('reorderRoles'), 1);
  assert.equal(count('reorderChannels'), 1);
  assert.equal(count('updateEveryone'), 1);
  assert.deepEqual(plan.blockers, []);
  // Roles first, then categories, then channels, so overwrites can resolve IDs.
  const kinds = plan.actions.map((a) => a.kind);
  assert.ok(kinds.lastIndexOf('createRole') < kinds.indexOf('createCategory'));
  assert.ok(kinds.lastIndexOf('createCategory') < kinds.indexOf('createChannel'));
});

test('matching server: nothing to do (re-runs are safe)', () => {
  const plan = planLayout(desired, matchingSnapshot());
  assert.deepEqual(plan.actions, []);
  assert.deepEqual(plan.unmanaged, []);
});

test("fresh server: adopts Discord's default #general and leaves other defaults alone", () => {
  const snap = emptySnapshot();
  snap.channels.push(
    { id: '10', name: 'Text Channels', type: ChannelType.GuildCategory, parentId: null, topic: null, position: 0, overwrites: [] },
    { id: '11', name: 'general', type: ChannelType.GuildText, parentId: '10', topic: null, position: 0, overwrites: [] },
    { id: '12', name: 'General', type: ChannelType.GuildVoice, parentId: '10', topic: null, position: 0, overwrites: [] },
  );
  const plan = planLayout(desired, snap);
  const general = plan.actions.find((a) => a.kind === 'updateChannel' && a.key === 'general');
  assert.ok(general, '#general is moved, not duplicated');
  assert.equal(general.changes.parentKey, 'company');
  assert.ok(!plan.actions.some((a) => a.kind === 'createChannel' && a.key === 'general'));
  assert.deepEqual(plan.unmanaged.map((c) => c.name).sort(), ['General', 'Text Channels']);
  assert.ok(!plan.actions.some((a) => a.kind === 'deleteChannel'));
  const withDelete = planLayout(desired, snap, {}, { deleteUnmanaged: true });
  const deletes = withDelete.actions.filter((a) => a.kind === 'deleteChannel').map((a) => a.name);
  assert.deepEqual(deletes, ['General', 'Text Channels'], 'channels before their category');
});

test('renaming in the config renames in Discord (matched by saved ID)', () => {
  const snap = matchingSnapshot();
  const general = snap.channels.find((c) => c.name === 'general');
  general.name = 'old-general-name';
  const map = { channels: { general: general.id } };
  const plan = planLayout(desired, snap, map);
  assert.deepEqual(plan.actions.map((a) => a.kind), ['updateChannel']);
  assert.equal(plan.actions[0].changes.name, 'general');
});

test('a hand-edited permission is put back', () => {
  const snap = matchingSnapshot();
  const taxes = snap.channels.find((c) => c.name === 'taxes');
  const employeeId = snap.roles.find((r) => r.name === 'Employee').id;
  taxes.overwrites.push({ id: employeeId, type: OverwriteType.Role, allow: P.ViewChannel, deny: 0n });
  const plan = planLayout(desired, snap);
  assert.equal(plan.actions.length, 1);
  assert.deepEqual(plan.actions[0].changes.overwrites, ['employee']);
});

test("a hand-made overwrite for someone else on a personal inbox is left alone; the owner's is put back", () => {
  const snap = matchingSnapshot();
  const inbox = snap.channels.find((c) => c.name === 'inbox-jordan');
  inbox.overwrites.push({ id: '123456789012345678', type: OverwriteType.Member, allow: P.ViewChannel, deny: 0n });
  assert.deepEqual(planLayout(desired, snap).actions, [], 'members setup does not manage are kept, as before');
  inbox.overwrites = inbox.overwrites.filter((o) => o.type !== OverwriteType.Member || o.id === '123456789012345678');
  const plan = planLayout(desired, snap);
  assert.equal(plan.actions.length, 1);
  assert.deepEqual(plan.actions[0].changes.overwrites, ['@jordan']);
});

test('roles above the bot block setup with instructions', () => {
  const snap = matchingSnapshot();
  snap.roles.find((r) => r.name === 'Admin').position = 500;
  const plan = planLayout(desired, snap);
  assert.equal(plan.blockers.length, 1);
  assert.match(plan.blockers[0], /drag "AYC Bot"/);
});
