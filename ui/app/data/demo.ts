// Invented data for demo mode. No real people, customers or measurements.
// Only the inputs are made up: the cases and scores come from the same detection code as live mode.
import { placeKey, type DetectInput } from '../model/detect';
import { DEFAULT_SETTINGS, PRECISION } from '../model/scoring';
import type { Activity, AppCoverage, History, Settings, Sighting } from '../model/types';

type City = [country: string, lon: number, lat: number];
export const DEMO_CITIES: Record<string, City> = {
  Singapore: ['SG', 103.82, 1.35], 'São Paulo': ['BR', -46.63, -23.55], Sydney: ['AU', 151.21, -33.87], Frankfurt: ['DE', 8.68, 50.11],
  London: ['GB', -0.13, 51.51], Vancouver: ['CA', -123.12, 49.28], 'New York': ['US', -74.01, 40.71], Tokyo: ['JP', 139.69, 35.69],
  Toronto: ['CA', -79.38, 43.65], Mumbai: ['IN', 72.88, 19.08], Munich: ['DE', 11.58, 48.14], Dublin: ['IE', -6.26, 53.35],
  'Kuala Lumpur': ['MY', 101.69, 3.14], Jakarta: ['ID', 106.85, -6.21], Paris: ['FR', 2.35, 48.86], Madrid: ['ES', -3.7, 40.42],
  Chicago: ['US', -87.63, 41.88], Amsterdam: ['NL', 4.9, 52.37], Bangkok: ['TH', 100.5, 13.75], Manila: ['PH', 120.98, 14.6],
  Seoul: ['KR', 126.98, 37.57], 'Hong Kong': ['HK', 114.17, 22.32], Perth: ['AU', 115.86, -31.95], Melbourne: ['AU', 144.96, -37.81],
  Auckland: ['NZ', 174.76, -36.85], Delhi: ['IN', 77.21, 28.61], Dubai: ['AE', 55.27, 25.2], Istanbul: ['TR', 28.98, 41.01],
  Cairo: ['EG', 31.24, 30.04], Nairobi: ['KE', 36.82, -1.29], Johannesburg: ['ZA', 28.05, -26.2], Stockholm: ['SE', 18.07, 59.33],
  Warsaw: ['PL', 21.01, 52.23], Rome: ['IT', 12.5, 41.9], Lisbon: ['PT', -9.14, 38.72], Boston: ['US', -71.06, 42.36],
  Miami: ['US', -80.19, 25.76], Dallas: ['US', -96.8, 32.78], Seattle: ['US', -122.33, 47.61], 'Los Angeles': ['US', -118.24, 34.05],
  'Mexico City': ['MX', -99.13, 19.43], Bogotá: ['CO', -74.07, 4.71], Lima: ['PE', -77.04, -12.05], Santiago: ['CL', -70.67, -33.45],
  'Buenos Aires': ['AR', -58.38, -34.6], Surabaya: ['ID', 112.75, -7.25], 'Ho Chi Minh City': ['VN', 106.63, 10.82], Taipei: ['TW', 121.56, 25.03],
};

const NOW = Date.UTC(2026, 11, 27, 10, 0);
const MIN = 60_000;
export const DEMO_WINDOW = { from: NOW - 24 * 60 * MIN, to: NOW };

export const DEMO_SETTINGS: Settings = { ...DEFAULT_SETTINGS, knownExits: ['Example Corporate VPN'], excludedUsers: ['svc-batch@example.com'] };

interface Script {
  user: string | null;
  app: string;
  from: string;
  to: string;
  fromPoint: 'gps' | 'city' | 'log';
  toPoint: 'gps' | 'city' | 'log';
  gap: number;
  /** When B was first seen, as minutes before the end of the window */
  ago: number;
  link?: 'session' | 'device';
  mapped?: boolean;
  /** Countries in the user's history. A user without one gets no "new" evidence */
  history?: string[];
  newDevice?: boolean;
  newIsp?: boolean;
  failed?: number;
  sensitive?: number;
  rooted?: boolean;
  browserChanged?: boolean;
  isp?: string;
  sharedIp?: boolean;
}

const SCRIPT: Script[] = [
  { user: 'a.tan', app: 'Retail Banking Web', from: 'Singapore', to: 'São Paulo', fromPoint: 'city', toPoint: 'log', gap: 42, ago: 46, mapped: true, history: ['SG'], newIsp: true, failed: 4, sensitive: 1 },
  { user: 'n.ong', app: 'Wealth Portal', from: 'Bangkok', to: 'Warsaw', fromPoint: 'city', toPoint: 'city', gap: 9, ago: 87, link: 'session', history: ['TH'], browserChanged: true },
  { user: 'j.moss', app: 'Retail Banking Web', from: 'Sydney', to: 'Frankfurt', fromPoint: 'city', toPoint: 'city', gap: 95, ago: 69, history: ['AU'], newDevice: true, newIsp: true },
  { user: 'r.cole', app: 'Mobile Banking', from: 'London', to: 'Vancouver', fromPoint: 'gps', toPoint: 'log', gap: 0, ago: 100, history: ['GB'], rooted: true },
  { user: 'm.ito', app: 'Wealth Portal', from: 'New York', to: 'Tokyo', fromPoint: 'city', toPoint: 'city', gap: 180, ago: 138, history: ['US', 'JP'], newDevice: true, newIsp: true },
  { user: 's.roy', app: 'Mobile Banking', from: 'Toronto', to: 'Mumbai', fromPoint: 'gps', toPoint: 'gps', gap: 410, ago: 235, history: ['CA'], newDevice: true },
  { user: 'l.lim', app: 'Mobile Banking', from: 'Kuala Lumpur', to: 'Jakarta', fromPoint: 'gps', toPoint: 'city', gap: 35, ago: 263, history: ['MY', 'ID'], newDevice: true },
  { user: 'c.diaz', app: 'Merchant Console', from: 'Paris', to: 'Madrid', fromPoint: 'city', toPoint: 'city', gap: 40, ago: 302, history: ['FR', 'ES'], sharedIp: true },
  { user: 'k.weber', app: 'Staff Workspace', from: 'Munich', to: 'Dublin', fromPoint: 'city', toPoint: 'city', gap: 12, ago: 349, link: 'session', history: ['DE', 'IE'], isp: 'Example Corporate VPN' },
  { user: 't.hall', app: 'Staff Workspace', from: 'Chicago', to: 'Amsterdam', fromPoint: 'city', toPoint: 'city', gap: 55, ago: 394, link: 'device', history: ['US', 'NL'] },
  { user: null, app: 'Public Website', from: 'Seoul', to: 'Lima', fromPoint: 'city', toPoint: 'city', gap: 18, ago: 58, link: 'session', history: ['KR'], browserChanged: true, newIsp: true },
  { user: null, app: 'Merchant Console', from: 'Dubai', to: 'Istanbul', fromPoint: 'city', toPoint: 'city', gap: 25, ago: 132, link: 'device', history: ['AE'], newIsp: true },
  { user: null, app: 'Public Website', from: 'Boston', to: 'Dallas', fromPoint: 'city', toPoint: 'city', gap: 3, ago: 210, link: 'session', history: ['US'], sharedIp: true },
];

function place(name: string, from: 'gps' | 'city' | 'log'): Pick<Sighting, 'place' | 'point'> {
  const [country, lon, lat] = DEMO_CITIES[name];
  return { place: { city: name, country }, point: { lat, lon, radiusKm: PRECISION[from].radiusKm, from } };
}

export interface DemoData extends DetectInput {
  coverage: AppCoverage[];
  people: { name: string; country: string; lat: number; lon: number; sessions: number }[];
}

export function demoData(): DemoData {
  const sightings: Sighting[] = [];
  const activity: Activity[] = [];
  const history = new Map<string, History>();
  const usersByIp = new Map([['203.0.113.10', 64]]);

  SCRIPT.forEach((s, i) => {
    const userKey = s.user && `${s.user}@example.com`;
    const session = `demo-session-${i}`;
    const device = `demo-device-${i}`;
    const seenAtB = NOW - s.ago * MIN;
    const leftA = seenAtB - s.gap * MIN;
    const toLog = s.toPoint === 'log';
    const homeIsp = s.isp ?? 'Example Home Broadband';
    const a: Sighting = {
      id: session, sessionId: session, instanceId: device, userKey, identityMatch: 'same',
      source: s.fromPoint === 'gps' ? 'rum-mobile' : 'rum-web', sourceName: 'RUM', application: s.app,
      // An overlap means the first stay goes on after the second one starts.
      firstSeen: leftA - 34 * MIN, lastSeen: s.gap === 0 ? leftA + 20 * MIN : leftA, ...place(s.from, s.fromPoint),
      browser: s.fromPoint === 'gps' ? undefined : 'Chrome', os: s.fromPoint === 'gps' ? 'Android' : 'Windows',
      isp: homeIsp, tampered: s.rooted, records: 12 + i,
    };
    const b: Sighting = {
      id: `${session}-b`, userKey, identityMatch: s.mapped ? 'mapped' : 'same',
      source: toLog ? 'log-login' : s.toPoint === 'gps' ? 'rum-mobile' : 'rum-web', sourceName: toLog ? 'Login logs' : 'RUM', application: s.app,
      firstSeen: seenAtB, lastSeen: seenAtB + (toLog ? 0 : 11 * MIN), ...place(s.to, s.toPoint), records: toLog ? 1 : 7 + i,
      ip: s.sharedIp ? '203.0.113.10' : toLog ? '198.51.100.24' : undefined,
      ...(toLog ? {} : {
        sessionId: s.link === 'session' ? session : `${session}-b`,
        instanceId: s.link || !s.newDevice ? device : `${device}-b`,
        browser: s.browserChanged ? 'Firefox' : a.browser, os: a.os,
        isp: s.newIsp ? 'Example Hosting' : homeIsp,
      }),
    };
    // Known devices of a user who has two of them do not share an ID, or the device rule would apply.
    if (!toLog && !s.link && !s.newDevice) b.instanceId = `${device}-b`;
    // A log record names no provider. Its address does, and the login source in this story resolves it.
    if (toLog && s.newIsp) b.isp = 'Example Hosting';
    sightings.push(a, b);
    if (s.history) {
      const known: History = {
        countries: new Set(s.history), isps: new Set([homeIsp]),
        instances: new Set(s.newDevice ? [device] : [device, `${device}-b`]),
        days: new Map([[placeKey(a), 21]]),
      };
      history.set(userKey ?? device, known);
    }
    for (let n = 0; n < (s.failed ?? 0); n++) activity.push({ userKey: userKey!, time: seenAtB - (n + 1) * MIN, from: 'log', kind: 'failed-login', ip: b.ip, application: s.app });
    for (let n = 0; n < (s.sensitive ?? 0); n++) activity.push({ userKey: userKey!, time: seenAtB + (n + 6) * MIN, from: 'log', kind: 'sensitive', ip: b.ip, application: s.app });
  });

  // Ordinary people who moved at ordinary speed, so that detection also has something to reject.
  const names = Object.keys(DEMO_CITIES);
  names.forEach((name, i) => {
    const t = DEMO_WINDOW.from + ((i * 97) % 1300) * MIN;
    sightings.push({
      id: `demo-visit-${i}`, sessionId: `demo-visit-${i}`, instanceId: `demo-visitor-${i}`, userKey: `user${i}@example.com`, identityMatch: 'same',
      source: 'rum-web', sourceName: 'RUM', application: i % 2 ? 'Retail Banking Web' : 'Mobile Banking',
      firstSeen: t, lastSeen: t + 9 * MIN, ...place(name, 'city'), browser: 'Chrome', os: 'Windows', isp: 'Example Home Broadband', records: 5,
    });
  });
  // One traveller with a plausible but busy day: four cities by train.
  ['Amsterdam', 'Paris', 'Frankfurt', 'Munich'].forEach((name, i) =>
    sightings.push({
      id: `demo-train-${i}`, sessionId: `demo-train-${i}`, instanceId: 'demo-train', userKey: 'e.visser@example.com', identityMatch: 'same',
      source: 'rum-web', sourceName: 'RUM', application: 'Staff Workspace', firstSeen: Date.UTC(2026, 11, 27, i * 2 + 1), lastSeen: Date.UTC(2026, 11, 27, i * 2 + 1, 10),
      ...place(name, 'city'), browser: 'Edge', os: 'Windows', isp: 'Example Mobile', records: 3,
    }));
  // Someone guessing passwords from one address.
  for (let i = 0; i < 46; i++)
    activity.push({ userKey: `user${i % 23}@example.com`, time: NOW - (400 - i * 2) * MIN, from: 'log', kind: 'failed-login', ip: '198.51.100.77', application: 'Retail Banking Web' });

  const coverage: AppCoverage[] = [
    // application, sessions, without user, usable %, identified users
    ['Retail Banking Web', 5900, 350, 91, 1480], ['Mobile Banking', 14200, 280, 97, 3920], ['Wealth Portal', 1900, 400, 74, 640],
    ['Merchant Console', 3300, 1290, 58, 1150], ['Staff Workspace', 4100, 20, 99, 860], ['Public Website', 22000, 21340, 3, 41],
  ].map(([application, sessions, withoutUser, usable, identifiedUsers]) => ({
    application: application as string, sessions: sessions as number, withoutUser: withoutUser as number,
    usable: Math.round(((sessions as number) * (usable as number)) / 100), identifiedUsers: identifiedUsers as number,
  }));
  const people = names.map((name, i) => ({ name, country: DEMO_CITIES[name][0], lon: DEMO_CITIES[name][1], lat: DEMO_CITIES[name][2], sessions: 40 + ((i * 7919) % 460) }));
  return { sightings, activity, history, usersByIp, coverage, people };
}
