import { EVIDENCE, bandOf, haversineKm, scoreApplication, scoreConfidence, scoreRisk, testTrip, type EvidenceId, type Trip } from './scoring';
import type { Activity, AppCoverage, ApplicationScore, History, Point, RuleId, Settings, Sighting, TravelCase } from './types';

export interface DetectInput {
  sightings: Sighting[];
  activity: Activity[];
  /** Keyed by user, or by device for sessions without a user */
  history: Map<string, History>;
  /** Distinct users per IP address */
  usersByIp: Map<string, number>;
}

type Located = Sighting & { point: Point };
const HOUR = 3_600_000;

export const placeKey = (s: Pick<Sighting, 'place'>): string =>
  [s.place.country, s.place.region ?? '', s.place.city ?? ''].join('|').toLowerCase();

/** 53-bit string hash, so that a case ID reveals neither the user nor the session. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The first rule that applies wins, so a pair opens at most one case. */
export function matchRule(a: Sighting, b: Sighting): RuleId | null {
  const same = (x?: string | null, y?: string | null) => x != null && x === y;
  if (same(a.sessionId, b.sessionId)) return 'session';
  if (same(a.instanceId, b.instanceId)) return 'device';
  return same(a.userKey, b.userKey) ? 'account' : null;
}

/** Folds records of one client in one place into a single stay, as long as nothing happened elsewhere in between. */
export function mergeStays(sightings: Sighting[]): Sighting[] {
  const out: Sighting[] = [];
  const open = new Map<string, Sighting>();
  for (const s of [...sightings].sort((a, b) => a.firstSeen - b.firstSeen)) {
    const subject = s.userKey ?? s.instanceId ?? s.sessionId ?? s.id;
    const last = open.get(subject);
    if (
      last && placeKey(last) === placeKey(s) && last.source === s.source && last.application === s.application &&
      last.sessionId === s.sessionId && last.instanceId === s.instanceId && last.browser === s.browser &&
      last.os === s.os && last.isp === s.isp && last.ip === s.ip
    ) {
      last.lastSeen = Math.max(last.lastSeen, s.lastSeen);
      last.records += s.records;
      last.tampered ||= s.tampered;
      continue;
    }
    const copy = { ...s };
    out.push(copy);
    open.set(subject, copy);
  }
  return out;
}

function groupBy(items: Located[], key: (s: Located) => string | null | undefined): Located[][] {
  const groups = new Map<string, Located[]>();
  for (const s of items) {
    const k = key(s);
    if (k == null) continue;
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

function collectEvidence(rule: RuleId, a: Located, b: Located, input: DetectInput, s: Settings, rumUsers: Set<string>, seenBefore: (x: Located, instance: string) => boolean) {
  const evidence: EvidenceId[] = [];
  const past = input.history.get(b.userKey ?? b.instanceId ?? '');
  const isLog = (x: Sighting) => x.source.startsWith('log');

  if (rule === 'account') {
    // A device is unfamiliar only if there is earlier knowledge to compare with.
    const unknownDevice = (x: Located) => !!x.instanceId && !!past?.instances.size && !past.instances.has(x.instanceId) && !seenBefore(x, x.instanceId);
    const logOnly = isLog(b) && !!b.userKey && rumUsers.has(b.userKey);
    if (unknownDevice(a) || unknownDevice(b) || logOnly) evidence.push('unfamiliarClient');
  }
  if (past?.countries.size && [a, b].some((x) => !past.countries.has(x.place.country))) evidence.push('newCountry');
  if (past?.isps.size && [a, b].some((x) => x.isp && !past.isps.has(x.isp))) evidence.push('newIsp');

  const mine = b.userKey ? input.activity.filter((e) => e.userKey === b.userKey) : [];
  const failures = mine.filter((e) => e.kind === 'failed-login' && e.time <= b.firstSeen && e.time >= b.firstSeen - HOUR);
  const failedLoginsBefore = Math.max(...(['log', 'rum'] as const).map((from) => failures.filter((e) => e.from === from).length));
  const sensitiveAfter = mine.filter((e) => e.kind === 'sensitive' && e.time >= b.firstSeen && e.time <= b.firstSeen + HOUR).length;
  if (failedLoginsBefore) evidence.push('failedLogins');
  if (sensitiveAfter) evidence.push('sensitiveAction');
  if (a.tampered || b.tampered) evidence.push('tamperedClient');

  if (rule !== 'account') {
    const changed = (['browser', 'os'] as const).some((k) => a[k] && b[k] && a[k] !== b[k]);
    evidence.push(changed ? 'clientChanged' : 'sameDevice');
  }
  const exits = new Set(s.knownExits.map((x) => x.trim().toLowerCase()));
  const known = (x: Located) => [x.isp, x.ip].some((v) => v && exits.has(v.toLowerCase()));
  const shared = (x: Located) => !!x.ip && (input.usersByIp.get(x.ip) ?? 0) >= s.sharedExitUsers;
  if (known(a) || known(b)) evidence.push('knownEgress');
  else if (shared(a) || shared(b)) evidence.push('sharedEgress');
  if (past && [a, b].every((x) => (past.days.get(placeKey(x)) ?? 0) >= 3)) evidence.push('habitualPair');

  const order = Object.keys(EVIDENCE);
  evidence.sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return { evidence, failedLoginsBefore, sensitiveAfter };
}

export function detect(input: DetectInput, settings: Settings): TravelCase[] {
  const excluded = new Set(settings.excludedUsers.map((u) => u.trim().toLowerCase()));
  const stays = mergeStays(input.sightings.filter((s) => !s.userKey || !excluded.has(s.userKey.toLowerCase())));
  const located = stays.filter((s): s is Located => !!s.point);
  const rumUsers = new Set(stays.filter((s) => s.source.startsWith('rum') && s.userKey).map((s) => s.userKey as string));

  const firstUse = new Map<string, number>();
  for (const s of located)
    if (s.userKey && s.instanceId) {
      const k = `${s.userKey}\n${s.instanceId}`;
      firstUse.set(k, Math.min(firstUse.get(k) ?? Infinity, s.firstSeen));
    }
  const seenBefore = (x: Located, instance: string) => (firstUse.get(`${x.userKey}\n${instance}`) ?? Infinity) < x.firstSeen;

  // Index first, so that a pair found through two rules is tested once.
  const pairs = new Map<string, { a: Located; b: Located; trip: Trip; gap: number }>();
  const index = new Map(located.map((s, i) => [s, i]));
  const consider = (a: Located, b: Located) => {
    const id = `${index.get(a)}-${index.get(b)}`;
    if (pairs.has(id) || placeKey(a) === placeKey(b)) return;
    const gap = Math.max(0, (b.firstSeen - a.lastSeen) / 60_000);
    const trip = testTrip(a.point, b.point, gap, settings);
    if (trip.impossible) pairs.set(id, { a, b, trip, gap });
  };
  for (const key of [(s: Located) => s.sessionId, (s: Located) => s.instanceId, (s: Located) => s.userKey])
    for (const group of groupBy(located, key)) {
      group.sort((x, y) => x.firstSeen - y.firstSeen || x.lastSeen - y.lastSeen);
      for (let i = 0; i < group.length; i++)
        for (let j = i + 1; j < group.length; j++) {
          // The next one always, and later ones only while they overlap this stay.
          if (j > i + 1 && group[j].firstSeen > group[i].lastSeen) break;
          consider(group[i], group[j]);
        }
    }

  const cases = new Map<string, TravelCase>();
  for (const { a, b, trip, gap } of pairs.values()) {
    const rule = matchRule(a, b);
    if (!rule) continue;
    const identified = !!(a.userKey || b.userKey);
    const identity = !identified ? 'device' : a.identityMatch === 'mapped' || b.identityMatch === 'mapped' ? 'mapped' : 'same';
    const { evidence, failedLoginsBefore, sensitiveAfter } = collectEvidence(rule, a, b, input, settings, rumUsers, seenBefore);
    const { risk, parts } = scoreRisk(trip.ratio, evidence);
    const found: TravelCase = {
      id: hash([rule, a.id, placeKey(a), a.firstSeen, b.id, placeKey(b), b.firstSeen].join('|')),
      rule, identified, from: a, to: b,
      distanceKm: trip.distanceKm, minDistanceKm: trip.minDistanceKm, gapMinutes: gap,
      simultaneous: trip.simultaneous, minSpeedKmh: trip.minSpeedKmh,
      parts, risk, band: bandOf(risk), identity,
      confidence: scoreConfidence(a.point, b.point, trip.distanceKm, identity),
      occurrences: 1, failedLoginsBefore, sensitiveAfter,
    };
    // Someone who switches back and forth all day is one case, not fifty.
    const subject = b.userKey ?? a.userKey ?? b.instanceId ?? b.sessionId;
    const fold = [rule, subject, ...[placeKey(a), placeKey(b)].sort()].join('\n');
    const kept = cases.get(fold);
    if (!kept) cases.set(fold, found);
    else {
      const best = found.risk > kept.risk ? found : kept;
      cases.set(fold, { ...best, occurrences: kept.occurrences + 1 });
    }
  }
  return [...cases.values()].sort((x, y) => y.risk - x.risk || y.confidence - x.confidence || y.to.firstSeen - x.to.firstSeen);
}

export function scoreApplications(coverage: AppCoverage[], cases: TravelCase[]): ApplicationScore[] {
  return coverage
    .map((c) => {
      const own = cases.filter((x) => x.identified && x.to.application === c.application);
      const risk = scoreApplication(own.map((x) => ({ userKey: (x.to.userKey ?? x.from.userKey) as string, risk: x.risk, confidence: x.confidence })), c.identifiedUsers);
      return { ...c, risk, band: risk === null ? null : bandOf(risk), cases: own.length, coverage: c.sessions ? (100 * c.usable) / c.sessions : 0 };
    })
    .sort((a, b) => (b.risk ?? -1) - (a.risk ?? -1) || b.sessions - a.sessions);
}

export interface ManyPlaces { userKey: string; day: string; places: string[] }

/** Users seen in more places in one UTC day than the limit. Cities closer than 100 km count as one. */
export function manyPlaces(sightings: Sighting[], limit: number): ManyPlaces[] {
  const days = new Map<string, Sighting[]>();
  for (const s of sightings) {
    if (!s.userKey) continue;
    const key = `${new Date(s.firstSeen).toISOString().slice(0, 10)}\n${s.userKey}`;
    const list = days.get(key);
    if (list) list.push(s);
    else days.set(key, [s]);
  }
  const out: ManyPlaces[] = [];
  for (const [key, list] of days) {
    const distinct: Sighting[] = [];
    for (const s of list) {
      const seen = distinct.some((d) => (s.point && d.point ? haversineKm(s.point, d.point) < 100 : s.place.country === d.place.country));
      if (!seen) distinct.push(s);
    }
    const [day, userKey] = key.split('\n');
    if (distinct.length > limit) out.push({ userKey, day, places: distinct.map((d) => d.place.city ?? d.place.country) });
  }
  return out;
}

export interface FailedLoginGroup { subject: string; kind: 'user' | 'address' | 'device'; count: number; last: number }

/** Counts per user, per address in logs, and per device for RUM sessions without a user. */
export function failedLogins(activity: Activity[], limit: number): FailedLoginGroup[] {
  const groups = new Map<string, FailedLoginGroup & { from: Activity['from'] }>();
  for (const e of activity) {
    if (e.kind !== 'failed-login') continue;
    const device = e.userKey ? undefined : e.instanceId;
    for (const [kind, key, subject] of [['user', e.userKey, e.userKey], ['address', e.ip, e.ip], ['device', device, e.client ?? device]] as const) {
      if (!key || !subject) continue;
      const id = [e.from, kind, key].join('\n');
      const g = groups.get(id) ?? { subject, kind, count: 0, last: 0, from: e.from };
      g.count++;
      g.last = Math.max(g.last, e.time);
      groups.set(id, g);
    }
  }
  // RUM and a log can both report one attempt, so the larger count is kept instead of the sum.
  const best = new Map<string, FailedLoginGroup>();
  for (const [id, { from, ...g }] of groups) {
    const key = id.slice(from.length);
    if (g.count > (best.get(key)?.count ?? 0)) best.set(key, g);
  }
  return [...best.values()].filter((g) => g.count >= limit).sort((a, b) => b.count - a.count);
}

/** Users with log activity and no RUM session. Empty when there is no RUM data to compare with. */
export function withoutFrontend(sightings: Sighting[]): string[] {
  const rum = new Set<string>();
  const log = new Set<string>();
  for (const s of sightings) if (s.userKey) (s.source.startsWith('rum') ? rum : log).add(s.userKey);
  return rum.size ? [...log].filter((u) => !rum.has(u)) : [];
}
