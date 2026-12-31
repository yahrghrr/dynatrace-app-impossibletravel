import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addLogCoverage, buildHistory, logRows, rumSightings } from '../ui/app/data/adapters';
import { DEMO_SETTINGS, demoData } from '../ui/app/data/demo';
import { DOC_QUERIES, logSightings } from '../ui/app/data/queries';
import { detect, failedLogins, manyPlaces, mergeStays, scoreApplications, withoutFrontend } from '../ui/app/model/detect';
import { PlaceIndex, countryCode } from '../ui/app/model/places';
import { DEFAULT_SETTINGS, EVIDENCE, haversineKm, scoreRisk, speedPoints, testTrip, type EvidenceId } from '../ui/app/model/scoring';
import type { Point, Sighting } from '../ui/app/model/types';

import { dailyBytes } from '../ui/app/model/usage';

const places = new PlaceIndex(readFileSync('ui/assets/places.tsv', 'utf8'));
const at = (lat: number, lon: number, radiusKm = 50): Point => ({ lat, lon, radiusKm, from: 'city' });
const T0 = Date.UTC(2026, 0, 10, 12);
const MIN = 60_000;
const SG = { place: { country: 'SG', city: 'Singapore' }, point: at(1.35, 103.82) };
const BR = { place: { country: 'BR', city: 'São Paulo' }, point: at(-23.55, -46.63) };
const KL = { place: { country: 'MY', city: 'Kuala Lumpur' }, point: at(3.14, 101.69) };
let n = 0;
const sight = (over: Partial<Sighting>): Sighting => ({
  id: `s${n++}`, userKey: 'u', identityMatch: 'same', source: 'rum-web', sourceName: 'RUM', application: 'App',
  firstSeen: T0, lastSeen: T0, records: 1, ...SG, ...over,
});
const run = (sightings: Sighting[], over = {}, settings = {}) =>
  detect({ sightings, activity: [], history: new Map(), usersByIp: new Map(), ...over }, { ...DEFAULT_SETTINGS, ...settings });

describe('trip test', () => {
  it('measures across the date line the short way', () => {
    expect(haversineKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 })).toBeCloseTo(222.4, 0);
  });
  it('keeps speed points between 40 and 60', () => {
    expect([1, 2, 8, 100, Infinity].map(speedPoints)).toEqual([40, 47, 60, 60, 60]);
  });
  it('subtracts both radii and needs 300 km', () => {
    const t = testTrip(at(0, 0), at(0, 3.5), 0, DEFAULT_SETTINGS);
    expect(t.distanceKm).toBeGreaterThan(300);
    expect(t.impossible).toBe(false);
  });
  it('treats the limit itself as impossible and just under it as possible', () => {
    const d = haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 90 }) - 100;
    expect(testTrip(at(0, 0), at(0, 90), (d / 900) * 60, DEFAULT_SETTINGS).impossible).toBe(true);
    expect(testTrip(at(0, 0), at(0, 90), (d / 899) * 60, DEFAULT_SETTINGS).impossible).toBe(false);
  });
  it('applies every weight and keeps risk between 0 and 100', () => {
    for (const id of Object.keys(EVIDENCE) as EvidenceId[]) expect(scoreRisk(1, [id]).risk).toBe(40 + EVIDENCE[id].points);
    expect(scoreRisk(8, ['clientChanged', 'newCountry', 'unfamiliarClient', 'newIsp']).risk).toBe(100);
    expect(scoreRisk(1, ['sameDevice', 'knownEgress']).risk).toBe(0);
  });
});

describe('detection', () => {
  const b = { ...BR, firstSeen: T0 + 42 * MIN, lastSeen: T0 + 42 * MIN };
  it('opens one case per pair and picks the narrowest rule', () => {
    const both = { sessionId: 'x', instanceId: 'd' };
    expect(run([sight(both), sight({ ...both, ...b })]).map((c) => c.rule)).toEqual(['session']);
    expect(run([sight({ instanceId: 'd' }), sight({ instanceId: 'd', ...b })]).map((c) => c.rule)).toEqual(['device']);
    expect(run([sight({}), sight(b)]).map((c) => c.rule)).toEqual(['account']);
  });
  it('ignores different users, and unknown users without a shared device', () => {
    expect(run([sight({}), sight({ ...b, userKey: 'other' })])).toEqual([]);
    expect(run([sight({ userKey: null }), sight({ ...b, userKey: null })])).toEqual([]);
  });
  it('marks jumps without a user as unidentified, with lower confidence', () => {
    const [c] = run([sight({ userKey: null, instanceId: 'd' }), sight({ ...b, userKey: null, instanceId: 'd' })]);
    expect(c.identified).toBe(false);
    expect(c.confidence).toBe(Math.round(100 * 0.8 * 0.6 * (1 - 100 / c.distanceKm)));
  });
  it('allows a normal flight', () => {
    expect(run([sight({}), sight({ ...BR, firstSeen: T0 + 24 * 60 * MIN, lastSeen: T0 + 24 * 60 * MIN })])).toEqual([]);
  });
  it('calls overlapping stays simultaneous, also behind a stay in between', () => {
    const long = sight({ lastSeen: T0 + 300 * MIN });
    const near = sight({ firstSeen: T0 + 10 * MIN, lastSeen: T0 + 11 * MIN, ...KL, point: at(1.4, 103.9) });
    const [c] = run([long, near, sight({ ...b })]);
    expect(c.simultaneous).toBe(true);
    expect(c.minSpeedKmh).toBeNull();
  });
  it('needs a point on both sides', () => {
    expect(run([sight({}), sight({ ...b, point: undefined })])).toEqual([]);
  });
  it('claims nothing is new when there is no history', () => {
    const [c] = run([sight({ instanceId: 'a', isp: 'x' }), sight({ ...b, instanceId: 'b', isp: 'y' })]);
    expect(c.parts.map((p) => p.id)).toEqual(['speed']);
  });
  it('tells a copied session from a VPN', () => {
    const s = { sessionId: 'x', browser: 'Chrome' };
    expect(run([sight(s), sight({ ...s, ...b })])[0].parts[1].id).toBe('sameDevice');
    expect(run([sight(s), sight({ ...s, ...b, browser: 'Firefox' })])[0].parts[1].id).toBe('clientChanged');
  });
  it('skips excluded users', () => {
    expect(run([sight({}), sight(b)], {}, { excludedUsers: ['U'] })).toEqual([]);
  });
  it('folds repeated switching into one case', () => {
    const list = Array.from({ length: 10 }, (_, i) => sight({ ...(i % 2 ? BR : SG), firstSeen: T0 + i * 30 * MIN, lastSeen: T0 + i * 30 * MIN }));
    const cases = run(list);
    expect(cases).toHaveLength(1);
    expect(cases[0].occurrences).toBe(9);
  });
  it('merges a stay only while the user was nowhere else', () => {
    const list = [SG, SG, BR, SG].map((p, i) => sight({ ...p, firstSeen: T0 + i, lastSeen: T0 + i }));
    expect(mergeStays(list)).toHaveLength(3);
  });
  it('does not put the user into the case ID', () => {
    const [a] = run([sight({ id: 'p', userKey: 'one' }), sight({ id: 'q', ...b, userKey: 'one' })]);
    const [c] = run([sight({ id: 'p', userKey: 'two' }), sight({ id: 'q', ...b, userKey: 'two' })]);
    expect(a.id).toBe(c.id);
  });
});

describe('places', () => {
  it('finds cities under the names location services use', () => {
    for (const [country, city, region] of [['BR', 'Sao Paulo'], ['US', 'New York', 'New York'], ['IN', 'Bangalore', 'Karnataka'], ['DE', 'Frankfurt', 'Hesse'], ['MY', 'Petaling Jaya', 'Selangor'], ['SG', 'Singapore'], ['UA', 'Kiev'], ['GB', 'London', 'England'], ['US', 'Portland', 'Oregon']])
      expect(places.find({ country, city, region }), city).toBeDefined();
  });
  it('uses the region to separate cities with one name', () => {
    expect(places.find({ country: 'US', city: 'Portland', region: 'Maine' })!.lon).toBeCloseTo(-70.3, 0);
    expect(places.find({ country: 'US', city: 'Portland', region: 'Oregon' })!.lon).toBeCloseTo(-122.7, 0);
  });
  it('gives no point when a name is ambiguous or unknown', () => {
    expect(places.find({ country: 'US', city: 'Springfield' })).toBeUndefined();
    expect(places.find({ country: 'US', city: 'Portland', region: 'Nevada' })).toBeUndefined();
    expect(places.find({ country: 'SG', city: 'Atlantis' })).toBeUndefined();
  });
  it('accepts country names and codes', () => {
    expect(['my', 'Malaysia', 'United States', 'Viet Nam', 'United Kingdom', 'Germany', 'nowhere', ''].map(countryCode)).toEqual(['MY', 'MY', 'US', 'VN', 'GB', 'DE', undefined, undefined]);
  });
});

describe('rows', () => {
  const source = { name: 'Logins', kind: 'login' as const, mappedUsers: false };
  it('never places a user by a failed login', () => {
    const r = logRows([{ time: '2026-01-10T12:00:00Z', user: 'A', result: 'failure', country: 'BR', city: 'São Paulo', join_key: '1', ip: '192.0.2.1' }], source, places);
    expect(r.sightings).toEqual([]);
    expect(r.activity).toMatchObject([{ userKey: 'a', kind: 'failed-login' }]);
  });
  it('prefers coordinates, then the city list, then keeps the country only', () => {
    const row = { time: '2026-01-10T12:00:00Z', user: 'a', country: 'BR', join_key: '1' };
    const r = logRows([{ ...row, latitude: -23.5, longitude: -46.6 }, { ...row, latitude: 0, longitude: 0, city: 'São Paulo' }, row], source, places);
    expect(r.sightings.map((s) => s.point?.from)).toEqual(['log', 'city', undefined]);
  });
  it('counts rows without a user or time as unusable', () => {
    expect(logRows([{ time: null, user: 'a' }, { time: '2026-01-10T12:00:00Z', user: null }], source, places).unusable).toBe(2);
  });
  it('reads RUM rows', () => {
    const [s] = rumSightings([{ 'dt.rum.session.id': 's', 'geo.country.iso_code': 'MY', 'geo.city.name': 'Kuala Lumpur', first_seen: '2026-01-10T12:00:00Z', last_seen: '2026-01-10T12:10:00Z', records: '7', 'browser.name': 'Chrome', 'user.identifier': 'Ann', webdriver: '1' }], places);
    expect(s).toMatchObject({ userKey: 'ann', source: 'rum-web', records: 7, tampered: true, point: { from: 'city' } });
  });
  it('keeps history per user, or per device without a user', () => {
    const h = buildHistory([{ user: 'Ann', instance: 'd1', country: 'MY', days: '4' }, { user: null, instance: 'd2', country: 'SG', days: '1' }]);
    expect([...h.keys()]).toEqual(['ann', 'd2']);
  });
  it('adds applications that only logs know', () => {
    const c = addLogCoverage([], [{ row: { app: 'Core', user: 'a', join_key: '1' }, source }, { row: { app: 'Core', user: null }, source }, { row: { app: 'Core', user: 'b', result: 'failure' }, source }], new Set(['1']));
    expect(c).toEqual([{ application: 'Core', sessions: 2, usable: 1, identifiedUsers: 1, withoutUser: 1 }]);
  });
});

describe('demo data', () => {
  const data = demoData();
  const cases = detect(data, DEMO_SETTINGS);
  const known = cases.filter((c) => c.identified);
  it('reproduces the worked example in the README', () => {
    const c = cases[0];
    expect([c.from.place.city, c.to.place.city, c.risk, c.confidence]).toEqual(['Singapore', 'São Paulo', 95, 72]);
    expect([Math.round(c.distanceKm), Math.round(c.minDistanceKm), Math.round(c.minSpeedKmh!)]).toEqual([15987, 15887, 22695]);
    expect(c.parts.map((p) => p.points)).toEqual([60, 10, 10, 5, 5, 5]);
  });
  it('covers all rules and bands, and separates sessions without a user', () => {
    expect(known).toHaveLength(10);
    expect(cases).toHaveLength(13);
    expect(new Set(cases.map((c) => c.rule)).size).toBe(3);
    expect(known.map((c) => [c.to.userKey!.split('@')[0], c.risk])).toMatchInlineSnapshot(`
      [
        [
          "a.tan",
          95,
        ],
        [
          "n.ong",
          90,
        ],
        [
          "r.cole",
          85,
        ],
        [
          "j.moss",
          85,
        ],
        [
          "m.ito",
          68,
        ],
        [
          "s.roy",
          67,
        ],
        [
          "l.lim",
          57,
        ],
        [
          "t.hall",
          30,
        ],
        [
          "c.diaz",
          29,
        ],
        [
          "k.weber",
          0,
        ],
      ]
    `);
  });
  it('leaves an application with too few users unscored', () => {
    const apps = scoreApplications(data.coverage, cases);
    expect(apps.find((a) => a.application === 'Public Website')!.risk).toBeNull();
    expect(apps[0].application).toBe('Wealth Portal');
  });
  it('feeds the other signals', () => {
    expect(manyPlaces(data.sightings, 3).map((x) => x.userKey)).toEqual(['e.visser@example.com']);
    expect(failedLogins(data.activity, 5).map((x) => x.kind)).toEqual(['address']);
    expect(withoutFrontend(data.sightings)).toEqual([]);
  });
});

describe('queries', () => {
  it('match docs/queries', () => {
    for (const [name, query] of Object.entries(DOC_QUERIES)) expect(readFileSync(`docs/queries/${name}.dql`, 'utf8').trim(), name).toBe(query);
  });
  it('tolerate a trailing pipe or blank lines in what an admin typed', () => {
    expect(logSightings({ recordsQuery: 'fetch logs |\n\n', locationQuery: 'fetch logs' })).toContain('fetch logs\n| append');
  });
});

describe('polling', () => {
  const runs = [{ bytes: 100 }, { bytes: 50 }, { bytes: 1000, history: true }];
  it('reads once when automatic refresh is off', () => {
    expect(dailyBytes(runs, { refreshMinutes: 15, autoRefresh: false, historyHours: 6 })).toEqual({ refresh: 150, history: 1000, perDay: 1150 });
  });
  it('counts each refresh, and the history only after its own interval', () => {
    expect(dailyBytes(runs, { refreshMinutes: 15, autoRefresh: true, historyHours: 6 }).perDay).toBe(32 * 150 + 2 * 1000);
    expect(dailyBytes(runs, { refreshMinutes: 240, autoRefresh: true, historyHours: 1 }).perDay).toBe(2 * 150 + 2 * 1000);
  });
});
