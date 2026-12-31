export type LocationSource = 'gps' | 'log' | 'city' | 'country';
export type SourceKind = 'rum-web' | 'rum-mobile' | 'log-login' | 'log-transaction';
export type RuleId = 'session' | 'device' | 'account';
export type IdentityMatch = 'same' | 'mapped' | 'device';
export type Band = 'critical' | 'high' | 'medium' | 'low';

export interface Place {
  city?: string;
  region?: string;
  /** Two-letter code */
  country: string;
}

export interface Point {
  lat: number;
  lon: number;
  radiusKm: number;
  from: Exclude<LocationSource, 'country'>;
}

/** One user, in one place, for one stretch of time. Detection only sees sightings. */
export interface Sighting {
  /** Session ID or log join key. Used to build case IDs, so it must not hold a name. */
  id: string;
  userKey: string | null;
  identityMatch: 'same' | 'mapped';
  source: SourceKind;
  sourceName: string;
  application: string;
  /** Epoch milliseconds */
  firstSeen: number;
  lastSeen: number;
  place: Place;
  point?: Point;
  sessionId?: string;
  instanceId?: string;
  browser?: string;
  os?: string;
  tampered?: boolean;
  isp?: string;
  ip?: string;
  /** How many raw records were merged into this sighting */
  records: number;
}

/** Something that is not a sighting on its own: a failed login or a transaction. */
export interface Activity {
  /** null for a failed login in a RUM session where nobody logged in afterwards */
  userKey: string | null;
  from: 'log' | 'rum';
  time: number;
  kind: 'failed-login' | 'sensitive';
  ip?: string;
  application?: string;
  /** RUM only: the browser, and words that describe it to a person */
  instanceId?: string;
  client?: string;
}

/** What was seen for a user, or for a device without a user, before the time window. */
export interface History {
  countries: Set<string>;
  isps: Set<string>;
  instances: Set<string>;
  /** Place key to number of days on which it was seen */
  days: Map<string, number>;
}

export interface LoginPage {
  application: string;
  /** Part of the page address, such as /app/login */
  address: string;
}

export interface Settings {
  maxSpeedKmh: number;
  minDistanceKm: number;
  overlapMinutes: number;
  /** Users behind one IP address before it counts as a shared exit */
  sharedExitUsers: number;
  /** Provider names or IP addresses of known VPN and proxy exits */
  knownExits: string[];
  /** Service or shared accounts that never open a case */
  excludedUsers: string[];
  /** Countries, or cities 100 km apart, in one day before a user is flagged */
  maxPlacesPerDay: number;
  /** Failed logins per user, address or device before they are flagged */
  failedLoginLimit: number;
  /** Login pages that an admin entered, for applications where the automatic choice is missing or wrong */
  loginPages: LoginPage[];
  /** Results younger than this are used again instead of running the queries */
  refreshMinutes: number;
  /** Runs the queries at each interval while the app is open and visible */
  autoRefresh: boolean;
  /** History changes slowly and is the largest read, so it has its own interval */
  historyHours: number;
  /** Days before the time window that decide what is new for a user. 0 turns that evidence off */
  historyDays: number;
}

export interface ScorePart {
  id: string;
  label: string;
  points: number;
}

export interface TravelCase {
  id: string;
  rule: RuleId;
  identified: boolean;
  from: Sighting & { point: Point };
  to: Sighting & { point: Point };
  distanceKm: number;
  minDistanceKm: number;
  gapMinutes: number;
  simultaneous: boolean;
  /** null when the sightings overlap */
  minSpeedKmh: number | null;
  parts: ScorePart[];
  risk: number;
  confidence: number;
  band: Band;
  identity: IdentityMatch;
  /** Pairs with the same rule, subject and places that were folded into this case */
  occurrences: number;
  failedLoginsBefore: number;
  sensitiveAfter: number;
}

export interface AppCoverage {
  application: string;
  sessions: number;
  usable: number;
  identifiedUsers: number;
  withoutUser: number;
  /** Sessions that carry a user ID which the viewer may not see */
  hiddenUser?: number;
}

export interface ApplicationScore extends AppCoverage {
  risk: number | null;
  band: Band | null;
  cases: number;
  /** Share of sessions with a user and a location, 0 to 100 */
  coverage: number;
}
