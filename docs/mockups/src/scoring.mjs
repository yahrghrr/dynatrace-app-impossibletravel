// Reference implementation of the scoring described in the README.
// The mockups are rendered from its output, so their numbers follow the documented rules.
export const CONFIG = { maxSpeedKmh: 900, minDistanceKm: 300, overlapMinutes: 5, appScale: 1 };

export const EVIDENCE = {
  unfamiliarClient: [10, 'Unfamiliar client'],
  newCountry: [10, 'Country new for this user or device'],
  newIsp: [5, 'Network provider new to them'],
  failedLogins: [5, 'Failed logins just before'],
  sensitiveAction: [5, 'Sensitive action afterwards'],
  tamperedClient: [5, 'Rooted device or automated browser'],
  clientChanged: [20, 'Browser or system changed on one device'],
  sameDevice: [-30, 'Same device, nothing changed'],
  knownEgress: [-30, 'Known VPN or proxy exit'],
  sharedEgress: [-15, 'Exit shared by many users'],
  habitualPair: [-15, 'User often alternates between these places'],
};

// Location sources: radius in km and location quality.
export const PRECISION = {
  gps: { radius: 10, quality: 0.95, label: 'Mobile GPS' },
  log: { radius: 50, quality: 0.9, label: 'Log query coordinates' },
  city: { radius: 50, quality: 0.8, label: 'City lookup (RUM or logs)' },
};
export const IDENTITY = { same: 1.0, mapped: 0.9, device: 0.6 };

// Checked in this order, so one pair of sightings opens at most one case.
export const RULES = { session: 'Session jump', device: 'Device jump', account: 'Account travel' };

/** a, b: { sessionId, instanceId, userKey, browser, os }. Returns the rule and the client evidence, or null. */
export function matchRule(a, b) {
  const same = (k) => a[k] != null && a[k] === b[k];
  const rule = same('sessionId') ? 'session' : same('instanceId') ? 'device' : same('userKey') ? 'account' : null;
  if (!rule || rule === 'account') return rule && { rule, flags: [] };
  const changed = ['browser', 'os'].some((k) => a[k] != null && b[k] != null && a[k] !== b[k]);
  return { rule, flags: [changed ? 'clientChanged' : 'sameDevice'] };
}

const rad = (d) => (d * Math.PI) / 180;
export function haversineKm([lon1, lat1], [lon2, lat2]) {
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const band = (s) => (s >= 80 ? 'critical' : s >= 60 ? 'high' : s >= 40 ? 'medium' : 'low');

/** a, b: { coords:[lon,lat], source, radius? }; gapMinutes: last seen at A to first seen at B. */
export function scorePair({ a, b, gapMinutes, flags = [], identity = 'same' }) {
  const pa = PRECISION[a.source], pb = PRECISION[b.source];
  const ra = a.radius ?? pa.radius, rb = b.radius ?? pb.radius;
  const distance = haversineKm(a.coords, b.coords);
  const minDistance = Math.max(0, distance - ra - rb);
  const simultaneous = gapMinutes <= CONFIG.overlapMinutes;
  const minSpeed = simultaneous ? Infinity : minDistance / (gapMinutes / 60);
  const ratio = minSpeed / CONFIG.maxSpeedKmh;
  const isCase = minDistance >= CONFIG.minDistanceKm && ratio >= 1;
  if (!isCase) return { isCase, distance, minDistance, minSpeed };
  const base = Math.round(40 + 20 * Math.min(1, Math.log2(ratio) / 3));
  const parts = [['Travel speed', base], ...flags.map((f) => [EVIDENCE[f][1], EVIDENCE[f][0]])];
  const risk = Math.max(0, Math.min(100, parts.reduce((s, [, v]) => s + v, 0)));
  const confidence = Math.round(
    100 * Math.min(pa.quality, pb.quality) * IDENTITY[identity] * (1 - (ra + rb) / distance));
  return { isCase, distance, minDistance, minSpeed, simultaneous, ratio, radii: [ra, rb], parts, risk, confidence, band: band(risk) };
}

/** Each user's worst case counts once; normalised per 1,000 identified users. */
export function scoreApplication(cases, identifiedUsers) {
  const worst = new Map();
  for (const c of cases) worst.set(c.user, Math.max(worst.get(c.user) ?? 0, (c.risk * c.confidence) / 1e4));
  const exposure = [...worst.values()].reduce((s, v) => s + v, 0);
  const rate = (1000 * exposure) / identifiedUsers;
  return { exposure, rate, risk: Math.round(100 * (1 - Math.exp(-rate / CONFIG.appScale))) };
}
