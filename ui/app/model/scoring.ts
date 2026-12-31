import type { Band, IdentityMatch, LocationSource, Point, RuleId, ScorePart, Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  maxSpeedKmh: 900,
  minDistanceKm: 300,
  overlapMinutes: 5,
  sharedExitUsers: 20,
  knownExits: [],
  excludedUsers: [],
  maxPlacesPerDay: 3,
  failedLoginLimit: 5,
  loginPages: [],
  refreshMinutes: 15,
  autoRefresh: false,
  historyHours: 6,
  historyDays: 30,
};

export const EVIDENCE = {
  unfamiliarClient: { points: 10, label: 'Unfamiliar client', detail: 'A device not seen before for this user, or a log record with no RUM session. Account travel only' },
  newCountry: { points: 10, label: 'Country new for this user or device', detail: 'Not in their earlier history. Skipped when there is no history' },
  newIsp: { points: 5, label: 'Network provider new to them', detail: 'Not in their earlier history. Skipped when there is no history' },
  failedLogins: { points: 5, label: 'Failed logins just before', detail: 'In the hour before the second sighting' },
  sensitiveAction: { points: 5, label: 'Sensitive action afterwards', detail: 'A transaction record in the hour after the second sighting' },
  tamperedClient: { points: 5, label: 'Rooted device or automated browser', detail: 'Reported by RUM' },
  clientChanged: { points: 20, label: 'Browser or system changed on one device', detail: 'The session or device cookie may have been copied' },
  sameDevice: { points: -30, label: 'Same device, nothing changed', detail: 'Often one person switching on a VPN' },
  knownEgress: { points: -30, label: 'Known VPN or proxy exit', detail: 'On your list in Data setup' },
  sharedEgress: { points: -15, label: 'Exit shared by many users', detail: 'Many users share this address' },
  habitualPair: { points: -15, label: 'User often alternates between these places', detail: 'Both places on three or more earlier days' },
} as const;
export type EvidenceId = keyof typeof EVIDENCE;

export const PRECISION: Record<Exclude<LocationSource, 'country'>, { radiusKm: number; quality: number; label: string }> = {
  gps: { radiusKm: 10, quality: 0.95, label: 'Mobile GPS' },
  log: { radiusKm: 50, quality: 0.9, label: 'Log query coordinates' },
  city: { radiusKm: 50, quality: 0.8, label: 'City list (RUM or logs)' },
};
export const IDENTITY: Record<IdentityMatch, { quality: number; label: string }> = {
  same: { quality: 1, label: 'Same identifier' },
  mapped: { quality: 0.9, label: 'Mapped between systems' },
  device: { quality: 0.6, label: 'Device or session without a user' },
};
export const RULES: Record<RuleId, string> = {
  session: 'Session jump',
  device: 'Device jump',
  account: 'Account travel',
};
export const MIN_USERS_FOR_APP_SCORE = 100;

const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const bandOf = (risk: number): Band =>
  risk >= 80 ? 'critical' : risk >= 60 ? 'high' : risk >= 40 ? 'medium' : 'low';

export interface Trip {
  distanceKm: number;
  minDistanceKm: number;
  simultaneous: boolean;
  minSpeedKmh: number | null;
  /** Slowest possible speed divided by the limit. Infinity when simultaneous. */
  ratio: number;
  impossible: boolean;
}

/** gapMinutes: last seen at A to first seen at B. Zero or less when they overlap. */
export function testTrip(a: Point, b: Point, gapMinutes: number, s: Settings): Trip {
  const distanceKm = haversineKm(a, b);
  const minDistanceKm = Math.max(0, distanceKm - a.radiusKm - b.radiusKm);
  const simultaneous = gapMinutes <= s.overlapMinutes;
  const minSpeedKmh = simultaneous ? null : minDistanceKm / (gapMinutes / 60);
  const ratio = minSpeedKmh === null ? Infinity : minSpeedKmh / s.maxSpeedKmh;
  return {
    distanceKm,
    minDistanceKm,
    simultaneous,
    minSpeedKmh,
    ratio,
    impossible: minDistanceKm >= s.minDistanceKm && ratio >= 1,
  };
}

export const speedPoints = (ratio: number): number => Math.round(40 + 20 * Math.min(1, Math.log2(ratio) / 3));

export function scoreRisk(ratio: number, evidence: EvidenceId[]): { risk: number; parts: ScorePart[] } {
  const parts: ScorePart[] = [
    { id: 'speed', label: 'Travel speed', points: speedPoints(ratio) },
    ...evidence.map((id) => ({ id, label: EVIDENCE[id].label, points: EVIDENCE[id].points })),
  ];
  const total = parts.reduce((sum, p) => sum + p.points, 0);
  return { risk: Math.max(0, Math.min(100, total)), parts };
}

export function scoreConfidence(a: Point, b: Point, distanceKm: number, identity: IdentityMatch): number {
  const quality = Math.min(PRECISION[a.from].quality, PRECISION[b.from].quality);
  const spread = Math.max(0, 1 - (a.radiusKm + b.radiusKm) / distanceKm);
  return Math.round(100 * quality * IDENTITY[identity].quality * spread);
}

/** Each user's worst case counts once, per 1,000 identified users. */
export function scoreApplication(cases: { userKey: string; risk: number; confidence: number }[], identifiedUsers: number): number | null {
  if (identifiedUsers < MIN_USERS_FOR_APP_SCORE) return null;
  const worst = new Map<string, number>();
  for (const c of cases) worst.set(c.userKey, Math.max(worst.get(c.userKey) ?? 0, (c.risk * c.confidence) / 1e4));
  const exposure = [...worst.values()].reduce((sum, v) => sum + v, 0);
  return Math.round(100 * (1 - Math.exp((-1000 * exposure) / identifiedUsers)));
}
