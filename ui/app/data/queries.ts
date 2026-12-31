// The queries behind every widget. docs/queries holds the same text, and a test keeps them equal.
import type { LoginPage } from '../model/types';

export interface LogSource {
  /** Settings object ID. Missing until it is saved. */
  objectId?: string;
  version?: string;
  name: string;
  kind: 'login' | 'transaction';
  recordsQuery: string;
  locationQuery: string;
  /** True when its user names were matched to RUM users through a mapping */
  mappedUsers: boolean;
  enabled: boolean;
}

/** Shown to the person in the DQL tab, and sent to Grail unchanged. */
export interface QueryText {
  id: string;
  title: string;
  query: string;
}

export const RECORD_LIMIT = 50_000;

export interface Period { from: string; to: string }
export const SESSION_HOURS = 6;

/**
 * The user of each session. The session record is written only after the session has ended, so an
 * open session takes the last user ID that its events carry. A session is found by its start, so the
 * lookup has to begin before the time window: a web session can last six hours.
 */
const users = ({ from, to }: Period): string => {
  const at = `, from: "${from}", to: "${to}"`;
  return `| lookup [
    fetch user.sessions${at}
    | filter isNotNull(user.identifier)
    | fields dt.rum.session.id, user.identifier, seen = start_time, open = 0
    | append [
        fetch user.events${at}
        | filter characteristics.has_user_identifier == true and isNotNull(user.identifier)
        | fields dt.rum.session.id, user.identifier, seen = start_time, open = 1
      ]
    | sort open asc, seen desc
    | dedup dt.rum.session.id
    | fields dt.rum.session.id, user.identifier
  ], sourceField: dt.rum.session.id, lookupField: dt.rum.session.id, prefix: "session."`;
};

export const rumSightingsQuery = (sessions: Period): string => `// One row per session, client and place. Rows without a user ID go to the Unidentified section
fetch user.events
| filter dt.rum.user_type == "real_user" and isNotNull(geo.country.iso_code)
| summarize {
    first_seen = min(start_time),
    last_seen = max(end_time),
    records = count(),
    latitude = takeAny(geo.location.latitude),
    longitude = takeAny(geo.location.longitude),
    rooted = max(toLong(device.is_rooted)),
    webdriver = max(toLong(browser.is_webdriver))
  },
  by: { dt.rum.session.id, dt.rum.instance.id, frontend.name,
        browser.name, os.name, client.isp,
        geo.city.name, geo.region.name, geo.country.iso_code }
${users(sessions)}
| fieldsAdd user.identifier = session.user.identifier
| fieldsRemove session.user.identifier, session.dt.rum.session.id
| sort first_seen desc
| limit ${RECORD_LIMIT}`;

export const coverageQuery = (sessions: Period): string => `// Identified users per application, and the share of sessions that can be assessed
fetch user.events
| filter dt.rum.user_type == "real_user"
| summarize located = countIf(isNotNull(geo.city.name) or isNotNull(geo.location.latitude)),
    flagged = countIf(characteristics.has_user_identifier == true),
    by: { frontend.name, dt.rum.session.id }
${users(sessions)}
| summarize {
    sessions = count(),
    usable = countIf(located > 0 and isNotNull(session.user.identifier)),
    without_user_id = countIf(isNull(session.user.identifier)),
    hidden_user_id = countIf(flagged > 0 and isNull(session.user.identifier)),
    identified_users = countDistinct(session.user.identifier)
  }, by: { frontend.name }
| sort sessions desc`;

const quote = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const anyOf = (field: string, words: string[]) => words.map((w) => `contains(${field}, ${quote(w)}, caseSensitive: false)`).join(' or ');
const LOOKS_LIKE_LOGIN = anyOf('page.url.path', ['login', 'logon', '/log-in', '/signin', '/sign-in', '/sign_in']);

/** The page that each application most likely uses for logins, for people to confirm in Data setup. */
export const LOGIN_PAGES = `// Pages whose address looks like a login page, per application
fetch user.events
| filter dt.rum.user_type == "real_user" and characteristics.classifier == "navigation"
| filter ${LOOKS_LIKE_LOGIN}
| summarize loads = count(), by: { frontend.name, page.url.path }
| sort loads desc
| limit 500`;

/** An address that an admin entered for an application replaces the automatic choice for it. */
export const rumFailedLogins = (pages: LoginPage[], sessions: Period): string => {
  const entered = pages.map((p) => `(frontend.name == ${quote(p.application)} and contains(page.url.full, ${quote(p.address)}, caseSensitive: false))`);
  const others = pages.length ? `(not in(frontend.name, { ${pages.map((p) => quote(p.application)).join(', ')} }) and (${LOOKS_LIKE_LOGIN}))` : LOOKS_LIKE_LOGIN;
  return `// Failed logins: the login page opened with an error in its address, or came back after itself
fetch user.events
| filter dt.rum.user_type == "real_user" and characteristics.classifier == "navigation"
| filter ${[...entered, others].join('\n    or ')}
| filter ${anyOf('page.url.query', ['fail', 'error', 'invalid', 'denied', 'incorrect'])}
    or (page.source.url.path == page.url.path and performance.type == "navigate")
| fields start_time, dt.rum.session.id, dt.rum.instance.id, frontend.name, browser.name,
    geo.city.name, geo.country.iso_code
${users(sessions)}
| fieldsAdd user.identifier = session.user.identifier
| fieldsRemove session.user.identifier, session.dt.rum.session.id
| sort start_time desc
| limit ${RECORD_LIMIT}`;
};

export const PEOPLE = `// Dots on the globe: sessions per place
fetch user.events
| filter dt.rum.user_type == "real_user" and isNotNull(geo.city.name)
| summarize sessions = countDistinct(dt.rum.session.id),
    by: { geo.city.name, geo.region.name, geo.country.iso_code }
| sort sessions desc
| limit 2000`;

/** Runs over the days before the time window, so that "new" has something to be compared with. */
export const rumHistory = (from: string, to: string): string => `// Places, providers and devices each user had before the time window
fetch user.events, from: "${from}", to: "${to}"
| filter dt.rum.user_type == "real_user" and isNotNull(geo.country.iso_code)
${users({ from, to })}
| summarize days = countDistinct(bin(start_time, 24h)),
    by: { user = session.user.identifier, instance = dt.rum.instance.id, isp = client.isp,
          country = geo.country.iso_code, region = geo.region.name, city = geo.city.name }
| limit ${RECORD_LIMIT}`;

const tidy = (q: string) => q.trim().replace(/[\s|]+$/, '');

/**
 * Joins the two queries an admin entered. The empty rows declare the optional columns, so a query
 * may leave them out. Everything else is the admin's own text.
 */
export function logBase(s: Pick<LogSource, 'recordsQuery' | 'locationQuery'>): string {
  return `${tidy(s.recordsQuery)}
| append [ data record(result = "", app = "", ip = "") | limit 0 ]
| lookup [
${tidy(s.locationQuery)}
| append [ data record(join_key = "", country = "", region = "", city = "", latitude = 0.0, longitude = 0.0) | limit 0 ]
  ], sourceField: join_key, lookupField: join_key, prefix: "loc."`;
}

export function logSightings(s: Pick<LogSource, 'recordsQuery' | 'locationQuery'>, limit = RECORD_LIMIT): string {
  return `${logBase(s)}
| fields time, user = toString(user), join_key = toString(join_key), result = toString(result), app = toString(app), ip = toString(ip),
    country = toString(loc.country), region = toString(loc.region), city = toString(loc.city),
    latitude = toDouble(loc.latitude), longitude = toDouble(loc.longitude)
| sort time desc
| limit ${limit}`;
}

export function logHistory(s: Pick<LogSource, 'recordsQuery' | 'locationQuery'>): string {
  return `${logBase(s)}
| filter isNotNull(user) and isNotNull(loc.country)
| summarize days = countDistinct(bin(time, 24h)),
    by: { user = toString(user), country = toString(loc.country), region = toString(loc.region), city = toString(loc.city) }
| limit ${RECORD_LIMIT}`;
}

export const EXAMPLE_RECORDS = `// Example for the "Log records" field: logins written as JSON
fetch logs
| filter contains(content, "\\"action\\":\\"login\\"")
| parse content, "JSON:event"
| fields time = timestamp,
    user = event[username],
    result = event[outcome],
    app = event[application],
    ip = event[client_ip],
    join_key = event[request_id]`;

export const EXAMPLE_LOCATION = `// Example for the "Location" field: the same JSON logs carry a geo object
fetch logs
| filter contains(content, "\\"action\\":\\"login\\"")
| parse content, "JSON:event"
| filter isNotNull(event[geo][country])
| fields join_key = event[request_id],
    country = event[geo][country],
    region = event[geo][region],
    city = event[geo][city],
    latitude = event[geo][lat],
    longitude = event[geo][lon]`;

const DOC_PERIOD: Period = { from: '<6 hours before the window>', to: '<end of the window>' };
/** Written to docs/queries by `npm run docs:queries`. */
export const DOC_QUERIES: Record<string, string> = {
  'rum-sightings': rumSightingsQuery(DOC_PERIOD),
  coverage: coverageQuery(DOC_PERIOD),
  'people-by-place': PEOPLE,
  'login-pages': LOGIN_PAGES,
  'rum-failed-logins': rumFailedLogins([], DOC_PERIOD),
  'rum-history': rumHistory('<30 days before the window>', '<start of the window>'),
  'example-log-records': EXAMPLE_RECORDS,
  'example-log-location': EXAMPLE_LOCATION,
};
