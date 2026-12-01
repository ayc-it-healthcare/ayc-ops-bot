// The whole /contract flow against a stand-in Discord: founders sign and countersign each other,
// then Jordan's HR Lead agreement and 4% equity grant, including the CEO-only rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as config from '../config/bot.config.js';
import { openDb } from '../src/lib/db.js';
import contracts from '../src/modules/contracts.js';

function fakeDiscord() {
  let seq = 100;
  const nextId = () => String(++seq);
  const channels = new Map();
  const dms = [];
  const makeMessage = (channel, payload) => {
    const msg = { id: nextId(), url: `msg:${channel.name}`, ...payload, channel };
    msg.edit = async (p) => Object.assign(msg, p);
    channel.messages.set(msg.id, msg);
    return msg;
  };
  const makeChannel = (name) => {
    const ch = {
      id: nextId(), name, url: `channel:${name}`, archived: false, locked: false, deleted: false,
      messages: new Map(), members: new Set(),
    };
    ch.send = async (p) => makeMessage(ch, typeof p === 'string' ? { content: p } : p);
    ch.messages.fetch = async (id) => ch.messages.get(id);
    ch.setLocked = async (v) => { ch.locked = v; };
    ch.setArchived = async (v) => { ch.archived = v; };
    ch.delete = async () => { ch.deleted = true; };
    ch.threads = {
      create: async ({ name: threadName }) => {
        const t = makeChannel(threadName);
        t.members = { list: new Set(), add: async (id) => t.members.list.add(id) };
        channels.set(t.id, t);
        return t;
      },
    };
    channels.set(ch.id, ch);
    return ch;
  };
  const byKey = {};
  for (const key of ['contract-signing', 'contracts-archive', 'founder-agreements', 'audit-log', 'bot-logs']) byKey[key] = makeChannel(key);

  const people = {};
  const person = (id, username, roles = []) => {
    people[id] = { id, user: { id, username, bot: false, displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png' }, roles, send: async (p) => { dms.push({ to: id, ...p }); } };
    return people[id];
  };
  const ctx = {
    db: openDb(':memory:'),
    config,
    guild: {
      id: 'guild', ownerId: 'morgan',
      channels: { fetch: async (id) => channels.get(id) },
      members: { fetch: async (id) => people[id] },
    },
    hasRole: (member, ...keys) => keys.some((k) => people[member.id]?.roles.includes(k)),
    channel: async (key) => byKey[key],
  };
  return { ctx, byKey, channels, dms, person, people };
}

function interaction(member, { options = {}, fields = {} } = {}) {
  const i = {
    user: member.user, member, replies: [], modal: null, deferred: false,
    options: {
      getSubcommand: () => options.subcommand,
      getMember: (k) => options[k] ?? null,
      getUser: (k) => options[k]?.user ?? null,
      getString: (k) => options[k] ?? null,
      getNumber: (k) => options[k] ?? null,
      getInteger: (k) => options[k] ?? null,
    },
    fields: {
      getTextInputValue: (k) => fields[k],
      getStringSelectValues: (k) => [fields[k]],
    },
    commandName: 'contract',
  };
  i.reply = async (r) => { i.replies.push(r); };
  i.deferReply = async () => { i.deferred = true; };
  i.editReply = async (r) => { i.replies.push(typeof r === 'string' ? { content: r } : r); };
  i.showModal = async (m) => { i.modal = m.toJSON(); };
  return i;
}
const last = (i) => i.replies.at(-1)?.content ?? '';

test('founders, then Jordan: send, sign, countersign, file and look up', async () => {
  const { ctx, byKey, channels, dms, person } = fakeDiscord();
  const morgan = person('morgan', 'morgan', ['employee', 'leadership']);
  const destiny = person('destiny', 'destiny', ['employee', 'leadership']);
  const jordan = person('jordan', 'jordan', ['employee', 'hr']);
  const outsider = person('pending', 'newbie', ['pending']);

  const run = async (who, options) => {
    const i = interaction(who, { options });
    await contracts.command(i, ctx);
    return i;
  };
  const click = async (who, action, id, fields) => {
    const i = interaction(who, { fields });
    await contracts.component(i, ctx, action, [String(id)]);
    return i;
  };
  const contractRow = (id) => ctx.db.prepare('SELECT * FROM contracts WHERE id = ?').get(id);

  // Only the owner or a managing member can send founder agreements; Jordan (HR) can't yet.
  assert.match(last(await run(jordan, { subcommand: 'send', member: destiny, contract: 'founder:ceo' })), /server owner or a managing member/);
  // The owner sends both founder agreements.
  assert.match(last(await run(morgan, { subcommand: 'send', member: destiny, contract: 'founder:ceo' })), /Sent AYC-C-0001/);
  assert.match(last(await run(morgan, { subcommand: 'send', member: morgan, contract: 'founder:cfo' })), /Sent AYC-C-0002/);
  const founderThreads = [...channels.values()].filter((c) => c.name.includes('Chief'));
  assert.equal(founderThreads.length, 2);
  assert.ok(founderThreads.every((t) => t.messages.size === 2), 'intro + one agreement each');

  // Nobody can sign for the Company before signing their own founder agreement.
  assert.match(last(await click(morgan, 'countersign', 1)), /not waiting/);
  // The wrong person can't sign; a wrong name is rejected.
  assert.match(last(await click(morgan, 'sign', 1)), /Only <@destiny>/);
  assert.match(last(await click(destiny, 'signform', 1, { name: 'Avery', consent: 'agree' })), /doesn't match/);

  // Destiny signs: linked as CEO. Morgan signs: linked as CFO.
  assert.match(last(await click(destiny, 'signform', 1, { name: 'avery ellis', consent: 'agree' })), /Signed/);
  assert.match(last(await click(morgan, 'signform', 2, { name: 'Morgan Hale', consent: 'agree' })), /Signed/);
  assert.equal(contractRow(1).status, 'signed');
  assert.deepEqual(ctx.db.prepare('SELECT officer, user_id FROM officer_accounts ORDER BY officer').all(),
    [{ officer: 'ceo', user_id: 'destiny' }, { officer: 'cfo', user_id: 'morgan' }]);

  // A founder can't countersign their own agreement; the other founder can.
  assert.match(last(await click(morgan, 'countersign', 2)), /both sides/);
  const prompt = await click(morgan, 'countersign', 1);
  assert.equal(prompt.modal.custom_id, 'contracts:countersignform:1');
  assert.match(last(await click(morgan, 'countersignform', 1, { name: 'Morgan Hale', consent: 'agree' })), /fully executed/);
  assert.match(last(await click(destiny, 'countersignform', 2, { name: 'Avery Ellis', consent: 'agree' })), /fully executed/);
  assert.equal(contractRow(1).status, 'executed');
  assert.ok(contractRow(1).pdf.length > 5000, 'executed PDF stored');
  assert.equal(byKey['founder-agreements'].messages.size, 2, 'founder copies filed in #founder-agreements');
  assert.equal(byKey['contracts-archive'].messages.size, 0, 'and not in the HR archive');
  assert.ok(founderThreads.every((t) => t.locked && t.archived), 'threads close when done');

  // Pending members can't get agreements until onboarded.
  assert.match(last(await run(morgan, { subcommand: 'send', member: outsider, contract: 'role:eng-intern', legal_name: 'New Person' })), /onboarding first/);
  // Equity over the pool is refused.
  assert.match(last(await run(morgan, { subcommand: 'send', member: jordan, contract: 'role:hr-lead', legal_name: 'Jordan Price', equity_percent: 9 })), /exceed/);

  // Jordan's package: HR Lead agreement + 4% equity grant, in one thread.
  const sent = await run(morgan, { subcommand: 'send', member: jordan, contract: 'role:hr-lead', legal_name: 'Jordan Price', equity_percent: 4, start_date: '2026-10-07' });
  assert.match(last(sent), /Sent AYC-C-0003 and AYC-C-0004/);
  assert.equal(contractRow(4).parent_id, 3);
  assert.match(last(await run(morgan, { subcommand: 'send', member: jordan, contract: 'role:hr-lead', legal_name: 'Jordan Price', equity_percent: 1 })), /already has this agreement waiting/);

  await click(jordan, 'signform', 3, { name: 'Jordan Price', consent: 'agree' });
  await click(jordan, 'signform', 4, { name: 'Jordan Price', consent: 'agree' });
  // CFO signs the HR Lead agreement; only the CEO may sign the equity grant.
  assert.match(last(await click(morgan, 'countersignform', 3, { name: 'Morgan Hale', consent: 'agree' })), /fully executed/);
  assert.match(last(await click(morgan, 'countersign', 4)), /Only the CEO/);
  assert.match(last(await click(destiny, 'countersignform', 4, { name: 'Avery Ellis', consent: 'agree' })), /fully executed/);
  assert.equal(byKey['contracts-archive'].messages.size, 2);
  assert.equal(dms.filter((d) => d.to === 'jordan').length, 2, 'Jordan got both signed copies by DM');
  assert.ok(dms.every((d) => d.files?.length === 1));
  const company = JSON.parse(contractRow(4).company_signature);
  assert.equal(company.title, 'Chief Executive Officer');

  // /contract mine gives Jordan her two PDFs; /contract pool shows 4% granted, 4% left.
  const mine = await run(jordan, { subcommand: 'mine' });
  assert.equal(mine.replies[0].files.length, 2);
  assert.match(last(await run(jordan, { subcommand: 'pool' })), /Granted: 4\.0%.*Unallocated: \*\*4\.0%\*\*/s);
  // HR can send from now on, but can't see founder agreements in /contract list.
  const listed = last(await run(jordan, { subcommand: 'list' }));
  assert.match(listed, /AYC-C-0003/);
  assert.doesNotMatch(listed, /Chief Executive Officer · Destiny/);

  // Jordan (HR) sends an engineering lead package, then voids it: the pair goes, the pool frees up.
  const eng = person('lead', 'englead', ['employee', 'eng']);
  assert.match(last(await run(jordan, { subcommand: 'send', member: eng, contract: 'role:eng-lead', legal_name: 'Sam Rivera', equity_percent: 1.5 })), /AYC-C-0005 and AYC-C-0006/);
  assert.match(last(await run(jordan, { subcommand: 'pool' })), /Waiting for signatures: 1\.5%/);
  const v = await click(jordan, 'voidform', 6, { reason: 'Offer changed' });
  assert.match(last(v), /Voided AYC-C-0006 and AYC-C-0005/);
  assert.equal(contractRow(5).status, 'void');
  assert.match(last(await run(jordan, { subcommand: 'pool' })), /Unallocated: \*\*4\.0%\*\*/);
  // Executed agreements can't be voided.
  assert.match(last(await click(jordan, 'void', 3)), /can't be voided/);
  ctx.db.close();
});
