import { countryCode, type PlaceIndex } from '../model/places';
import { placeKey } from '../model/detect';
import { PRECISION } from '../model/scoring';
import type { Activity, AppCoverage, History, Place, Point, Sighting } from '../model/types';
import type { LogSource } from './queries';

export type Row = Record<string, unknown>;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : v instanceof Date ? v.getTime() : NaN;
  return Number.isNaN(t) ? undefined : t;
};
/** Letter case must not split one user into two. */
export const userKey = (v: unknown): string | null => text(v)?.toLowerCase() ?? null;

export function locate(place: Place, latitude: unknown, longitude: unknown, from: 'gps' | 'log', places: PlaceIndex): Point | undefined {
  const lat = num(latitude);
  const lon = num(longitude);
  // 0,0 is what broken location data looks like. Nobody logs in from there.
  if (lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0))
    return { lat, lon, radiusKm: PRECISION[from].radiusKm, from };
  const hit = places.find(place);
  return hit && { ...hit, radiusKm: PRECISION.city.radiusKm, from: 'city' };
}

export function rumSightings(rows: Row[], places: PlaceIndex): Sighting[] {
  const out: Sighting[] = [];
  for (const r of rows) {
    const country = countryCode(text(r['geo.country.iso_code']));
    const firstSeen = time(r.first_seen);
    const sessionId = text(r['dt.rum.session.id']);
    if (!country || firstSeen === undefined || !sessionId) continue;
    const place = { country, region: text(r['geo.region.name']), city: text(r['geo.city.name']) };
    const browser = text(r['browser.name']);
    out.push({
      id: sessionId, sessionId, instanceId: text(r['dt.rum.instance.id']),
      userKey: userKey(r['user.identifier']), identityMatch: 'same',
      source: num(r.latitude) !== undefined || !browser ? 'rum-mobile' : 'rum-web', sourceName: 'RUM',
      application: text(r['frontend.name']) ?? 'Unnamed frontend',
      firstSeen, lastSeen: Math.max(firstSeen, time(r.last_seen) ?? firstSeen),
      place, point: locate(place, r.latitude, r.longitude, 'gps', places),
      browser, os: text(r['os.name']), isp: text(r['client.isp']),
      tampered: num(r.rooted) === 1 || num(r.webdriver) === 1,
      records: num(r.records) ?? 1,
    });
  }
  return out;
}

/** Every application in RUM, with its most used page that looks like a login page. */
export function loginPages(coverage: Row[], pages: Row[]): { application: string; found?: string }[] {
  return coverage.map((c) => ({
    application: text(c['frontend.name']) ?? 'Unnamed frontend',
    found: text(pages.find((p) => p['frontend.name'] === c['frontend.name'])?.['page.url.path']),
  }));
}

export function rumFailures(rows: Row[]): Activity[] {
  const out: Activity[] = [];
  for (const r of rows) {
    const at = time(r.start_time);
    if (at === undefined) continue;
    const client = [text(r['browser.name']) ?? 'Unknown browser', text(r['geo.city.name']) ?? text(r['geo.country.iso_code'])].filter(Boolean).join(' in ');
    out.push({
      userKey: userKey(r['user.identifier']), from: 'rum', time: at, kind: 'failed-login', application: text(r['frontend.name']),
      instanceId: text(r['dt.rum.instance.id']) ?? text(r['dt.rum.session.id']), client,
    });
  }
  return out;
}

const FAILED = /fail|den(y|ied)|invalid|error|reject|unauthori[sz]ed|locked|^false$|^(4|5)\d\d$/i;

export interface LogRows {
  sightings: Sighting[];
  activity: Activity[];
  /** Rows without a user or a time, which nothing can use */
  unusable: number;
}

export function logRows(rows: Row[], source: Pick<LogSource, 'name' | 'kind' | 'mappedUsers'>, places: PlaceIndex): LogRows {
  const out: LogRows = { sightings: [], activity: [], unusable: 0 };
  for (const r of rows) {
    const user = userKey(r.user);
    const at = time(r.time);
    if (!user || at === undefined) {
      out.unusable++;
      continue;
    }
    const ip = text(r.ip);
    const application = text(r.app) ?? source.name;
    if (FAILED.test(text(r.result) ?? '')) {
      // A failed login is not proof that the user was there, so it is evidence and never a sighting.
      if (source.kind === 'login') out.activity.push({ userKey: user, time: at, from: 'log', kind: 'failed-login', ip, application });
      continue;
    }
    if (source.kind === 'transaction') out.activity.push({ userKey: user, time: at, from: 'log', kind: 'sensitive', ip, application });
    const country = countryCode(text(r.country));
    if (!country) continue;
    const place = { country, region: text(r.region), city: text(r.city) };
    out.sightings.push({
      id: text(r.join_key) ?? `${source.name}-${at}`, userKey: user, identityMatch: source.mappedUsers ? 'mapped' : 'same',
      source: source.kind === 'login' ? 'log-login' : 'log-transaction', sourceName: source.name,
      application, firstSeen: at, lastSeen: at, place,
      point: locate(place, r.latitude, r.longitude, 'log', places), ip, records: 1,
    });
  }
  return out;
}

/** Accepts rows of the RUM and the log history queries. */
export function buildHistory(rows: Row[]): Map<string, History> {
  const out = new Map<string, History>();
  for (const r of rows) {
    const country = countryCode(text(r.country));
    const instance = text(r.instance);
    if (!country) continue;
    for (const subject of [userKey(r.user) ?? instance]) {
      if (!subject) continue;
      let h = out.get(subject);
      if (!h) out.set(subject, (h = { countries: new Set(), isps: new Set(), instances: new Set(), days: new Map() }));
      h.countries.add(country);
      const isp = text(r.isp);
      if (isp) h.isps.add(isp);
      if (instance) h.instances.add(instance);
      const key = placeKey({ place: { country, region: text(r.region), city: text(r.city) } });
      h.days.set(key, Math.max(h.days.get(key) ?? 0, num(r.days) ?? 1));
    }
  }
  return out;
}

export function rumCoverage(rows: Row[]): AppCoverage[] {
  return rows.map((r) => ({
    application: text(r['frontend.name']) ?? 'Unnamed frontend',
    sessions: num(r.sessions) ?? 0,
    usable: num(r.usable) ?? 0,
    identifiedUsers: num(r.identified_users) ?? 0,
    withoutUser: num(r.without_user_id) ?? 0,
    hiddenUser: num(r.hidden_user_id) ?? 0,
  }));
}

/** Applications known only from logs. One that RUM also reports keeps its RUM figures. */
export function addLogCoverage(coverage: AppCoverage[], rows: { row: Row; source: Pick<LogSource, 'name'> }[], located: Set<string>): AppCoverage[] {
  const known = new Set(coverage.map((c) => c.application));
  const apps = new Map<string, { sessions: number; usable: number; without: number; users: Set<string> }>();
  for (const { row, source } of rows) {
    // A failed login is never a sighting, so it says nothing about how complete the data is.
    if (FAILED.test(text(row.result) ?? '')) continue;
    const name = text(row.app) ?? source.name;
    if (known.has(name)) continue;
    let a = apps.get(name);
    if (!a) apps.set(name, (a = { sessions: 0, usable: 0, without: 0, users: new Set() }));
    const user = userKey(row.user);
    a.sessions++;
    if (user) a.users.add(user);
    else a.without++;
    if (user && located.has(text(row.join_key) ?? '')) a.usable++;
  }
  return [
    ...coverage,
    ...[...apps].map(([application, a]) => ({ application, sessions: a.sessions, usable: a.usable, identifiedUsers: a.users.size, withoutUser: a.without })),
  ];
}

export function countUsersByIp(rows: Row[]): Map<string, number> {
  const users = new Map<string, Set<string>>();
  for (const r of rows) {
    const ip = text(r.ip);
    const user = userKey(r.user);
    if (!ip || !user) continue;
    const set = users.get(ip);
    if (set) set.add(user);
    else users.set(ip, new Set([user]));
  }
  return new Map([...users].map(([ip, set]) => [ip, set.size]));
}
