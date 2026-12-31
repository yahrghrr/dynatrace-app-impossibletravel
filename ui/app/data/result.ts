import type { Activity, AppCoverage, ApplicationScore, Sighting, TravelCase } from '../model/types';
import { detect, scoreApplications } from '../model/detect';
import { DEMO_SETTINGS, DEMO_WINDOW, demoData } from './demo';
import { EXAMPLE_LOCATION, EXAMPLE_RECORDS, LOGIN_PAGES, PEOPLE, SESSION_HOURS, coverageQuery, logSightings, rumFailedLogins, rumHistory, rumSightingsQuery, type LogSource } from './queries';

export interface QueryRun {
  id: string;
  title: string;
  query: string;
  from: string;
  to: string;
  /** null in demo mode, where nothing runs */
  ranAt: number | null;
  ms: number;
  rows: number;
  truncated: boolean;
  /** Data that Grail read */
  bytes?: number;
  /** Reads the days before the time window */
  history?: boolean;
  error?: string;
}

export interface SourceHealth {
  name: string;
  kind: 'rum' | 'login' | 'transaction';
  records: number;
  usablePercent: number;
  queryId: string;
  error?: string;
}

export interface PersonDot { name: string; country: string; lat: number; lon: number; sessions: number }

export interface AppResult {
  window: { from: string; to: string };
  runs: QueryRun[];
  cases: TravelCase[];
  sightings: Sighting[];
  activity: Activity[];
  coverage: AppCoverage[];
  applications: ApplicationScore[];
  health: SourceHealth[];
  people: PersonDot[];
  /** Applications in RUM, with the login page that was found for each */
  loginPages: { application: string; found?: string }[];
  unmatchedPlaces: { name: string; count: number }[];
  /** Sightings that name a city, whether or not it could be placed */
  withPlace: number;
}

export const DEMO_SOURCES: LogSource[] = [
  { objectId: 'demo-login', name: 'Login logs', kind: 'login', recordsQuery: EXAMPLE_RECORDS, locationQuery: EXAMPLE_LOCATION, mappedUsers: true, enabled: true },
];

export function demoResult(): AppResult {
  const data = demoData();
  const cases = detect(data, DEMO_SETTINGS);
  const window = { from: new Date(DEMO_WINDOW.from).toISOString(), to: new Date(DEMO_WINDOW.to).toISOString() };
  const sessionPeriod = { from: new Date(DEMO_WINDOW.from - SESSION_HOURS * 3_600_000).toISOString(), to: window.to };
  const past = new Date(DEMO_WINDOW.from - 30 * 86_400_000).toISOString();
  const run = (id: string, title: string, query: string): QueryRun => ({ id, title, query, ...window, ranAt: null, ms: 0, rows: 0, truncated: false });
  const sessions = data.coverage.reduce((n, c) => n + c.sessions, 0);
  const usable = data.coverage.reduce((n, c) => n + c.usable, 0);
  return {
    window, cases, sightings: data.sightings, activity: data.activity, coverage: data.coverage, people: data.people,
    applications: scoreApplications(data.coverage, cases),
    runs: [
      run('rum-sightings', 'RUM sightings', rumSightingsQuery(sessionPeriod)), run('coverage', 'Coverage', coverageQuery(sessionPeriod)), run('people', 'Sessions per place', PEOPLE),
      run('rum-history', 'RUM history', rumHistory(past, window.from)),
      run('rum-failed-logins', 'RUM failed logins', rumFailedLogins(DEMO_SETTINGS.loginPages, sessionPeriod)), run('login-pages', 'Login pages', LOGIN_PAGES),
      ...DEMO_SOURCES.map((s) => run(`log:${s.objectId}`, s.name, logSightings(s))),
    ],
    health: [
      { name: 'RUM events and sessions', kind: 'rum', records: sessions, usablePercent: (100 * usable) / sessions, queryId: 'coverage' },
      { name: 'Login logs', kind: 'login', records: 18240, usablePercent: 88, queryId: 'log:demo-login' },
    ],
    loginPages: data.coverage.map((c, i) => ({ application: c.application, found: i % 3 === 2 ? undefined : '/login' })),
    unmatchedPlaces: [], withPlace: data.sightings.length,
  };
}
