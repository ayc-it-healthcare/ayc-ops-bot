// The few Calendly API v2 calls the interview scheduler needs. CALENDLY_TOKEN is a personal
// access token from Calendly > Integrations & apps > API and webhooks.

const API = 'https://api.calendly.com';

async function call(method, path, { query = {}, body } = {}) {
  const url = new URL(path, API);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${process.env.CALENDLY_TOKEN}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const details = data.details ? ` ${JSON.stringify(data.details)}` : '';
    throw new Error(`Calendly ${method} ${url.pathname} answered ${res.status}: ${data.message ?? data.title ?? res.statusText}${details}`);
  }
  return data;
}

export const uuidOf = (uri) => uri.split('/').pop();

export const me = async () => (await call('GET', '/users/me')).resource;

export const eventTypes = async (userUri) => (await call('GET', '/event_types', { query: { user: userUri, count: 100 } })).collection;

// The event type of that name, turned off or not (callers check `active`), preferring an active one.
export function namedEventType(types, name) {
  const named = types.filter((e) => e.name.trim().toLowerCase() === name.trim().toLowerCase());
  return named.find((e) => e.active) ?? named[0] ?? null;
}

export async function findEventType(userUri, name) {
  const types = await eventTypes(userUri);
  const found = namedEventType(types, name);
  if (!found) throw new Error(`No Calendly event type is named "${name}" (found: ${types.map((e) => e.name).join(', ') || 'none'}).`);
  return found;
}

// Calendly replaces every rule on the event type with `rules`.
export const setAvailability = (eventTypeUri, timezone, rules) => call('PATCH', '/event_type_availability_schedules', {
  query: { event_type: eventTypeUri },
  body: { availability_rule: { timezone, rules } },
});

// Active bookings of these event types starting after `minStart`, soonest first.
export async function activeEvents(userUri, eventTypeUris, minStart) {
  const out = [];
  let page = null;
  do {
    const { collection, pagination } = await call('GET', '/scheduled_events', {
      query: { user: userUri, status: 'active', min_start_time: minStart, sort: 'start_time:asc', count: 100, ...(page ? { page_token: page } : {}) },
    });
    out.push(...collection.filter((e) => eventTypeUris.includes(e.event_type)));
    page = pagination?.next_page_token;
  } while (page);
  return out;
}

export const event = async (uuid) => (await call('GET', `/scheduled_events/${uuid}`)).resource;

// Calendly emails the invitee the cancellation, with `reason` in it.
export const cancelEvent = (uuid, reason) => call('POST', `/scheduled_events/${uuid}/cancellation`, { body: { reason } });

export const invitee = async (uuid) => (await call('GET', `/scheduled_events/${uuid}/invitees`, { query: { count: 1 } })).collection[0] ?? null;
