// The ActiveGate extension holds the same rules in Python. These files carry the app's results to its tests.
// After a change to the rules, scores or city list, run `npm test -- -u`, then the extension's own tests.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { detect, placeKey } from '../ui/app/model/detect';
import { PlaceIndex, countryNames } from '../ui/app/model/places';
import { DEFAULT_SETTINGS } from '../ui/app/model/scoring';
import type { History, Sighting } from '../ui/app/model/types';

const places = new PlaceIndex(readFileSync('ui/assets/places.tsv', 'utf8'));
const CITIES: [string, string | undefined, string][] = [
  ['MY', 'Selangor', 'Petaling Jaya'], ['MY', 'Kuala Lumpur', 'Kuala Lumpur'], ['RO', 'Bucharest', 'Bucharest'], ['DE', 'Hesse', 'Frankfurt am Main'],
  ['US', 'New York', 'New York'], ['SG', undefined, 'Singapore'], ['BR', 'São Paulo', 'São Paulo'], ['IN', 'Karnataka', 'Bangalore'],
];
const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 10);

/** Repeatable random numbers, so that the files change only when the rules do. */
function generator(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

function scenario(seed: number) {
  const pick = generator(seed);
  const history: Record<string, { countries: string[]; isps: string[]; devices: string[]; days: Record<string, number> }> = {};
  for (const user of ['u0', 'u1', 'd3'])
    if (pick(2))
      history[user] = {
        countries: pick(3) ? ['MY', 'RO'] : ['MY'], isps: pick(3) ? ['Home', 'Hosting'] : ['Home'], devices: pick(2) ? ['d0', 'd1'] : [],
        days: Object.fromEntries(CITIES.map(([country, region, city]) => [placeKey({ place: { country, region, city } }), 1 + pick(5)])),
      };
  const sessions = Array.from({ length: 6 + pick(10) }, (_, i) => {
    const [country, region, city] = CITIES[pick(CITIES.length)];
    const start = T0 + pick(1200) * MIN;
    return {
      id: `s${i}`, user: pick(4) ? `u${pick(3)}` : null, device: pick(5) ? `d${pick(5)}` : null, start, end: start + pick(90) * MIN, country, region, city,
      browser: pick(4) ? 'Chrome' : 'Firefox', os: pick(5) ? 'Windows' : null, isp: pick(3) ? 'Home' : 'Hosting', ip: `192.0.2.${pick(3)}`, tampered: !pick(8),
    };
  });
  const settings = { knownExits: pick(3) ? [] : ['hosting'], excludedUsers: pick(4) ? [] : ['U2'] };
  const usersByIp = { '192.0.2.1': 25, '192.0.2.2': 3 };

  // Shortly before a session starts, and apart from it, because the extension also counts attempts inside the second session.
  const failures = Array.from({ length: pick(5) }, () => ({ user: `u${pick(3)}`, time: sessions[pick(sessions.length)].start - pick(120) * MIN }));

  const cases = detect({
    activity: failures.map((f) => ({ userKey: f.user, time: f.time, from: 'rum', kind: 'failed-login' })), usersByIp: new Map(Object.entries(usersByIp)),
    history: new Map(Object.entries(history).map(([k, h]): [string, History] => [k, { countries: new Set(h.countries), isps: new Set(h.isps), instances: new Set(h.devices), days: new Map(Object.entries(h.days)) }])),
    sightings: sessions.map((s): Sighting => {
      const place = { country: s.country, region: s.region, city: s.city };
      const hit = places.find(place);
      return {
        id: s.id, sessionId: s.id, userKey: s.user, instanceId: s.device ?? undefined, identityMatch: 'same', source: 'rum-web', sourceName: 'RUM', application: 'App',
        firstSeen: s.start, lastSeen: s.end, place, point: hit && { ...hit, radiusKm: 50, from: 'city' },
        browser: s.browser, os: s.os ?? undefined, isp: s.isp, ip: s.ip, tampered: s.tampered, records: 1,
      };
    }),
  }, { ...DEFAULT_SETTINGS, ...settings });
  return {
    sessions, history, settings, usersByIp, failures,
    // Cases with equal scores have no fixed order, so both sides sort by session.
    expected: cases.map((c) => ({
      rule: c.rule, from: c.from.id, to: c.to.id, km: Math.round(c.distanceKm), gap: c.gapMinutes, risk: c.risk, band: c.band, confidence: c.confidence,
      occurrences: c.occurrences, evidence: c.parts.slice(1).map((p) => p.id),
    })).sort((a, b) => (a.from + a.to < b.from + b.to ? -1 : 1)),
  };
}

it('keeps the files of the ActiveGate extension up to date', async () => {
  const names = ['Springfield', 'Frankfurt', 'München', 'George Town', 'Bangalore', 'Łódź', 'Paris', 'San José', 'Kiev', 'St. Louis', 'Nowhere', 'Newcastle'];
  const lookups = names.flatMap((city) =>
    ['DE', 'US', 'IN', 'MY', 'PL', 'FR', 'CR', 'UA', 'GB'].flatMap((country) =>
      [undefined, 'Illinois', 'Hesse', 'Missouri', 'Bavaria'].map((region) => ({ country, region, city, point: places.find({ country, region, city }) ?? null }))));
  const scenarios = Array.from({ length: 60 }, (_, i) => scenario(i * 7919 + 1));
  expect(scenarios.flatMap((s) => s.expected).length).toBeGreaterThan(100);

  await expect(`${JSON.stringify(Object.fromEntries(countryNames()), null, 1)}\n`).toMatchFileSnapshot('../activegate-extension/impossible_travel/countries.json');
  const lines = (list: unknown[]) => list.map((x) => JSON.stringify(x)).join(',\n');
  await expect(`{"lookups":[\n${lines(lookups.filter((l) => l.point || !l.region))}\n],"scenarios":[\n${lines(scenarios)}\n]}\n`).toMatchFileSnapshot('../activegate-extension/tests/parity.json');
});
