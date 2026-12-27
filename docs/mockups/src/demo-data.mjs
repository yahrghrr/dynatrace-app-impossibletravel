// Invented demo data. No real people, customers or measurements.
import { scorePair, scoreApplication, band } from './scoring.mjs';
export const CITY = {
  Singapore: [103.82, 1.35], 'São Paulo': [-46.63, -23.55], Sydney: [151.21, -33.87], Frankfurt: [8.68, 50.11],
  London: [-0.13, 51.51], Vancouver: [-123.12, 49.28], 'New York': [-74.01, 40.71], Tokyo: [139.69, 35.69],
  Toronto: [-79.38, 43.65], Mumbai: [72.88, 19.08], Munich: [11.58, 48.14], Dublin: [-6.26, 53.35],
  'Kuala Lumpur': [101.69, 3.14], Jakarta: [106.85, -6.21], Paris: [2.35, 48.86], Madrid: [-3.70, 40.42],
  Chicago: [-87.63, 41.88], Amsterdam: [4.90, 52.37], Bangkok: [100.5, 13.75], Manila: [120.98, 14.6],
  Seoul: [126.98, 37.57], 'Hong Kong': [114.17, 22.32], Perth: [115.86, -31.95], Melbourne: [144.96, -37.81],
  Auckland: [174.76, -36.85], Delhi: [77.21, 28.61], Dubai: [55.27, 25.2], Istanbul: [28.98, 41.01],
  Cairo: [31.24, 30.04], Nairobi: [36.82, -1.29], Johannesburg: [28.05, -26.2], Stockholm: [18.07, 59.33],
  Warsaw: [21.01, 52.23], Rome: [12.5, 41.9], Lisbon: [-9.14, 38.72], Boston: [-71.06, 42.36],
  Miami: [-80.19, 25.76], Dallas: [-96.8, 32.78], Seattle: [-122.33, 47.61], 'Los Angeles': [-118.24, 34.05],
  'Mexico City': [-99.13, 19.43], Bogotá: [-74.07, 4.71], Lima: [-77.04, -12.05], Santiago: [-70.67, -33.45],
  'Buenos Aires': [-58.38, -34.6], Surabaya: [112.75, -7.25], 'Ho Chi Minh City': [106.63, 10.82], Taipei: [121.56, 25.03],
};
export const PEOPLE = Object.keys(CITY).map((name, i) => ({ name, coords: CITY[name], users: 40 + ((i * 7919) % 460) }));

const raw = [
  ['a.tan', 'Retail Banking Web', 'Singapore', 'city', 'São Paulo', 'log', 42, ['unfamiliarClient', 'newCountry', 'newIsp', 'failedLogins', 'sensitiveAction'], 'mapped', '09:14'],
  ['j.moss', 'Retail Banking Web', 'Sydney', 'city', 'Frankfurt', 'city', 95, ['unfamiliarClient', 'newCountry', 'newIsp'], 'same', '08:51'],
  ['r.cole', 'Mobile Banking', 'London', 'gps', 'Vancouver', 'log', 0, ['unfamiliarClient', 'newCountry', 'tamperedClient'], 'same', '08:20'],
  ['m.ito', 'Wealth Portal', 'New York', 'city', 'Tokyo', 'city', 180, ['unfamiliarClient', 'newIsp'], 'same', '07:42'],
  ['s.roy', 'Mobile Banking', 'Toronto', 'gps', 'Mumbai', 'gps', 410, ['unfamiliarClient', 'newCountry'], 'same', '06:05'],
  ['l.lim', 'Mobile Banking', 'Kuala Lumpur', 'gps', 'Jakarta', 'city', 35, ['unfamiliarClient'], 'same', '05:37'],
  ['c.diaz', 'Merchant Console', 'Paris', 'city', 'Madrid', 'city', 40, ['sharedEgress'], 'same', '04:58'],
  ['k.weber', 'Staff Workspace', 'Munich', 'city', 'Dublin', 'city', 12, ['sameDevice', 'knownEgress'], 'same', '04:11', 'session'],
  ['n.ong', 'Wealth Portal', 'Bangkok', 'city', 'Warsaw', 'city', 9, ['clientChanged', 'newCountry'], 'same', '08:33', 'session'],
  ['t.hall', 'Staff Workspace', 'Chicago', 'city', 'Amsterdam', 'city', 55, ['sameDevice'], 'same', '03:26', 'device'],
];
const toCase = ([user, app, from, sa, to, sb, gapMinutes, flags, identity, time, rule = 'account']) => ({
  user: user && `${user}@example.com`, rule, app, from, to, sa, sb, gapMinutes, flags, identity, time,
  ...scorePair({ a: { coords: CITY[from], source: sa }, b: { coords: CITY[to], source: sb }, gapMinutes, flags, identity }),
});
export const CASES = raw.map(toCase).sort((x, y) => y.risk - x.risk);

// Sessions without a user ID: only the session and device rules can apply.
export const UNIDENTIFIED = [
  [null, 'Public Website', 'Seoul', 'city', 'Lima', 'city', 18, ['clientChanged', 'newCountry', 'newIsp'], 'device', '09:02', 'session'],
  [null, 'Merchant Console', 'Dubai', 'city', 'Istanbul', 'city', 25, ['sameDevice', 'newCountry', 'newIsp'], 'device', '07:48', 'device'],
  [null, 'Public Website', 'Boston', 'city', 'Dallas', 'city', 3, ['sameDevice', 'sharedEgress'], 'device', '06:30', 'session'],
].map(toCase).sort((x, y) => y.risk - x.risk);
export const SESSIONS = [
  ['Public Website', 22000, 21340], ['Merchant Console', 3300, 1290], ['Wealth Portal', 1900, 400],
  ['Retail Banking Web', 5900, 350], ['Mobile Banking', 14200, 280], ['Staff Workspace', 4100, 20],
].map(([name, total, noId]) => ({ name, total, noId }));

export const APPS = [
  ['Retail Banking Web', 1480, 91], ['Mobile Banking', 3920, 97], ['Wealth Portal', 640, 74],
  ['Merchant Console', 1150, 58], ['Staff Workspace', 860, 99], ['Public Website', 0, 3],
].map(([name, users, coverage]) => {
  const cases = CASES.filter((c) => c.app === name);
  const score = users >= 100 ? scoreApplication(cases, users) : null;
  return { name, users, coverage, cases: cases.length, risk: score?.risk ?? null, band: score && band(score.risk) };
}).sort((x, y) => (y.risk ?? -1) - (x.risk ?? -1));

if (globalThis.process?.argv?.[1]?.endsWith('demo-data.mjs')) {
  console.table([...CASES, ...UNIDENTIFIED].map((c) => ({ user: c.user, rule: c.rule, route: `${c.from}>${c.to}`, km: Math.round(c.distance), min: Math.round(c.minDistance), kmh: Math.round(c.minSpeed), base: c.parts?.[0][1], risk: c.risk, conf: c.confidence, band: c.band })));
  console.table(APPS);
}
