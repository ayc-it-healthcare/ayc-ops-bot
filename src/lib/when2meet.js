// Reads a when2meet page. There's no API, but the page carries the grid as JavaScript:
// PeopleNames/PeopleIDs, TimeOfSlot (seconds) and AvailableAtSlot (who marked each slot). A "days
// of the week" event keeps its slots in one made-up week (Sun 12 Nov 1978, as UTC), so the UTC
// weekday, hour and minute are the wall-clock time the team meant.

export const SLOT_MINUTES = 15;

// { people: [name], slots: [{ weekday (0 = Sunday), minute (from midnight), free: [name] }] }
export function parseWhen2meet(html) {
  const people = new Map();
  for (const [, i, name] of html.matchAll(/PeopleNames\[(\d+)\] = '((?:[^'\\]|\\.)*)';/g)) people.set(i, { name: name.replace(/\\(.)/g, '$1') });
  for (const [, i, id] of html.matchAll(/PeopleIDs\[(\d+)\] = (\d+);/g)) if (people.has(i)) people.get(i).id = id;
  const times = new Map([...html.matchAll(/TimeOfSlot\[(\d+)\]=(\d+);/g)].map(([, i, t]) => [i, Number(t)]));
  if (!times.size) throw new Error('No time slots on the page. Check interviews.when2meetUrl.');
  if ([...times.values()].some((t) => t >= 1e9)) {
    throw new Error('The when2meet uses specific dates. Make a "days of the week" one so it repeats every week.');
  }

  const nameOf = new Map([...people.values()].map((p) => [p.id, p.name]));
  const free = new Map([...times.keys()].map((i) => [i, new Set()]));
  for (const [, i, id] of html.matchAll(/AvailableAtSlot\[(\d+)\]\.push\((\d+)\);/g)) {
    if (nameOf.has(id)) free.get(i)?.add(nameOf.get(id));
  }
  const slots = [...times].map(([i, t]) => {
    const d = new Date(t * 1000);
    return { weekday: d.getUTCDay(), minute: d.getUTCHours() * 60 + d.getUTCMinutes(), free: [...free.get(i)] };
  });
  return { people: [...people.values()].map((p) => p.name), slots };
}

export async function fetchWhen2meet(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`when2meet answered ${res.status}`);
  return parseWhen2meet(await res.text());
}
