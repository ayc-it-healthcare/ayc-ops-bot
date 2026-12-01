// Applicants from Wellfound. Wellfound has no employer API, but its emails reach contact@ and
// name the role each applicant applied for, in three shapes:
//   "<Name> is interested in <Role> at ayc it healthcare" (a new application)
//   "<First> and ayc it healthcare" from remail.wellfound.com, when they accept our outreach: the
//     body says "You reached out to <Full Name>" and quotes our "interest in the <Role> position"
//   "Re: Next Steps – <Role> Application | AYC IT Healthcare", replies from their own address
// The interviews module matches Calendly invitees to these to pick the track lead.

const fromWellfound = (address) => /(^|[@.])wellfound\.com$/i.test(address);

export function parseWellfound({ subject = '', fromAddress = '', fromName = '', text = '' }) {
  const interested = /^(.+?) is interested in (.+?) at ayc it healthcare/i.exec(subject);
  if (interested && fromWellfound(fromAddress)) return { name: interested[1].trim(), role: interested[2].trim() };

  if (/@remail\.wellfound\.com$/i.test(fromAddress)) {
    const flat = text.replace(/\s+/g, ' ');
    const role = /interest in the ([A-Za-z][\w &/-]{2,60}?) (?:position|role)\b/i.exec(flat)?.[1];
    const name = /You reached out to (.+?) \d+ (?:seconds?|minutes?|hours?|days?|weeks?) ago/.exec(flat)?.[1]
      ?? fromName.replace(/ via Wellfound.*$/i, '');
    return role && name ? { name: name.trim(), role: role.trim() } : null;
  }

  const nextSteps = /Next Steps\s*[–-]\s*(.+?) Application\s*\|\s*AYC IT Healthcare/i.exec(subject);
  if (nextSteps && fromName && !fromWellfound(fromAddress) && !/@aycit\.org$/i.test(fromAddress)) {
    return { name: fromName.trim(), email: fromAddress.toLowerCase(), role: nextSteps[1].trim() };
  }
  return null;
}

export function rememberApplicant(db, { name, email = null, role }, seenAt = new Date()) {
  db.prepare(`INSERT INTO applicants (name, email, role, seen_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (name, role) DO UPDATE SET email = COALESCE(excluded.email, applicants.email), seen_at = MAX(applicants.seen_at, excluded.seen_at)`)
    .run(name, email, role, new Date(seenAt).toISOString());
}

// Records the applicant an email is about, if it's a Wellfound one. Never throws: posting the
// email matters more.
export function recordWellfound(db, mail) {
  try {
    const applicant = parseWellfound(mail);
    if (applicant) rememberApplicant(db, applicant, mail.date ?? new Date());
    return applicant;
  } catch (err) {
    console.error(`wellfound: ${err.message}`);
    return null;
  }
}

const words = (name) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z\s'-]/g, ' ').split(/\s+/).filter(Boolean);

// The applicant a Calendly invitee is, from the closest match that points at one person: the
// same email; the same full name; the same first and last name ("Evan Stone" is "Evan Moss Stone");
// or, for a one-word name, the only applicant with that first name. Of several rows for that
// person (more than one role), the latest. Ambiguous: null.
export function matchApplicant(rows, { name = '', email = '' }) {
  const w = words(name);
  const latest = (matches) => [...matches].sort((a, b) => b.seen_at.localeCompare(a.seen_at))[0];
  const tiers = [
    (r) => email && r.email?.toLowerCase() === email.toLowerCase(),
    (r) => w.length && words(r.name).join(' ') === w.join(' '),
    (r) => w.length > 1 && words(r.name).length > 1 && words(r.name)[0] === w[0] && words(r.name).at(-1) === w.at(-1),
    (r) => w.length === 1 && words(r.name)[0] === w[0],
  ];
  for (const [i, tier] of tiers.entries()) {
    const matches = rows.filter(tier);
    if (!matches.length) continue;
    const people = new Set(matches.map((r) => words(r.name).join(' ')));
    return i === 0 || people.size === 1 ? latest(matches) : null;
  }
  return null;
}

export const trackFor = (role, tracks) => (role ? tracks.find((t) => t.role.test(role)) ?? null : null);
