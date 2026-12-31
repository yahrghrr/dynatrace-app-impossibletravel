// Runs the app's own queries on a real environment, over inline rows. Nothing is written there.
// Needs DT_APP_ENVIRONMENT_URL and DT_APP_PLATFORM_TOKEN with storage:*:read. Skipped without them.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addLogCoverage, buildHistory, logRows, loginPages, rumCoverage, rumFailures, rumSightings, type Row } from '../ui/app/data/adapters';
import { EXAMPLE_LOCATION, EXAMPLE_RECORDS, LOGIN_PAGES, PEOPLE, coverageQuery, logHistory, logSightings, rumFailedLogins, rumHistory, rumSightingsQuery } from '../ui/app/data/queries';
import { detect, failedLogins, scoreApplications } from '../ui/app/model/detect';
import { PlaceIndex } from '../ui/app/model/places';
import { DEFAULT_SETTINGS } from '../ui/app/model/scoring';
import { inline, testLogins, testRum } from './fixtures';

const url = process.env.DT_APP_ENVIRONMENT_URL?.replace(/\/$/, '');
const token = process.env.DT_APP_PLATFORM_TOKEN;
const now = Date.now();
const sessions = { from: new Date(now - 30 * 3_600_000).toISOString(), to: new Date(now).toISOString() };

async function dql(query: string): Promise<Row[]> {
  const res = await fetch(`${url}/platform/storage/query/v1/query:execute`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, requestTimeoutMilliseconds: 25_000, maxResultRecords: 5000, defaultTimeframeStart: new Date(now - 24 * 3_600_000).toISOString(), defaultTimeframeEnd: new Date(now).toISOString() }),
  });
  const body = (await res.json()) as { state?: string; result?: { records: Row[] }; error?: unknown };
  if (body.state !== 'SUCCEEDED' || !body.result) throw new Error(JSON.stringify(body.error ?? body.state).slice(0, 600));
  return body.result.records;
}

describe.skipIf(!url || !token)('on a real environment', { timeout: 60_000 }, () => {
  const places = new PlaceIndex(readFileSync('ui/assets/places.tsv', 'utf8'));
  const source = { name: 'Logins', kind: 'login' as const, mappedUsers: false };
  const logs = inline(testLogins(now), 'timestamp');
  const queries = { recordsQuery: EXAMPLE_RECORDS.replace('fetch logs', logs), locationQuery: EXAMPLE_LOCATION.replace('fetch logs', logs) };

  it('finds exactly the three planted trips in login logs', async () => {
    const [rows, history] = await Promise.all([dql(logSightings(queries)), dql(logHistory(queries))]);
    expect(rows).toHaveLength(testLogins(now).length);
    expect(history.length).toBeGreaterThan(100);
    const { sightings, activity } = logRows(rows, source, places);
    const cases = detect({ sightings, activity, history: new Map(), usersByIp: new Map() }, DEFAULT_SETTINGS);
    expect(cases.map((c) => c.to.userKey).sort()).toEqual(['test.alice@example.com', 'test.bob@example.com', 'test.gina@example.com']);
    expect(cases[0]).toMatchObject({ failedLoginsBefore: 4, risk: 65, confidence: 89 });
    expect(failedLogins(activity, 5).map((f) => [f.kind, f.count])).toEqual([['address', 30], ['user', 6], ['address', 6]]);
    const located = new Set(sightings.filter((s) => s.point).map((s) => s.id));
    const [app] = scoreApplications(addLogCoverage([], rows.map((row) => ({ row, source })), located), cases);
    expect(app.identifiedUsers).toBe(137);
    expect(app.risk).not.toBeNull();
  });

  it('accepts a location query that returns only a country', async () => {
    const rows = await dql(logSightings({ ...queries, locationQuery: 'data record(join_key = "r4", country = "SG")' }));
    expect(rows.filter((r) => r.country === 'SG')).toHaveLength(1);
  });

  it('reads RUM sightings, users, coverage, places and history', async () => {
    const rum = testRum(now);
    const swap = (q: string) => q
      .replace(/fetch user\.events(, from: "[^"]*", to: "[^"]*")?/g, () => inline(rum.events, 'start_time', 'end_time'))
      .replace(/fetch user\.sessions(, from: "[^"]*", to: "[^"]*")?/g, () => inline(rum.sessions, 'start_time'));
    const [rows, coverage, people, history, failed, pages, automatic] = await Promise.all([rumSightingsQuery(sessions), coverageQuery(sessions), PEOPLE, rumHistory('a', 'b'), rumFailedLogins([{ application: 'Test Portal', address: '/app/entrance' }], sessions), LOGIN_PAGES, rumFailedLogins([], sessions)].map((q) => dql(swap(q))));
    const sightings = rumSightings(rows, places);
    const activity = rumFailures(failed);
    expect(failedLogins(activity, 5).map((f) => [f.kind, f.subject, f.count])).toEqual([['user', 'rum.four', 6], ['device', 'Chrome in Madrid', 5], ['device', 'Chrome in Madrid', 5]]);
    expect(rumFailures(automatic).filter((a) => a.application === 'Test Portal')).toEqual([]);
    expect(loginPages(coverage, pages)).toEqual([{ application: 'Test Web', found: '/app/login' }, { application: 'Test Portal', found: undefined }]);
    expect(sightings).toHaveLength(10);
    expect(sightings.find((s) => s.sessionId === 's5')).toMatchObject({ source: 'rum-mobile', point: { from: 'gps' }, userKey: 'rum.three' });
    const cases = detect({ sightings, activity, history: new Map(), usersByIp: new Map() }, DEFAULT_SETTINGS);
    expect(cases.map((c) => [c.rule, c.identified, c.risk, c.parts[1]?.id])).toEqual([['session', true, 80, 'clientChanged'], ['account', true, 65, 'failedLogins'], ['device', false, 29, 'sameDevice']]);
    expect(rumCoverage(coverage)).toEqual([{ application: 'Test Web', sessions: 8, usable: 5, identifiedUsers: 4, withoutUser: 3, hiddenUser: 0 }, { application: 'Test Portal', sessions: 1, usable: 0, identifiedUsers: 0, withoutUser: 1, hiddenUser: 0 }]);
    expect(people).toHaveLength(9);
    expect(buildHistory(history).get('rum.one')?.countries).toEqual(new Set(['TH', 'PL']));
    expect(buildHistory(history).get('rum.four')?.countries).toEqual(new Set(['JP', 'PT']));
  });

  it('runs the live queries unchanged', async () => {
    await Promise.all([rumSightingsQuery(sessions), coverageQuery(sessions), PEOPLE, rumFailedLogins([], sessions), rumFailedLogins([{ application: 'a"b\\c', address: 'x"y' }], sessions), LOGIN_PAGES, rumHistory(new Date(now - 48 * 3_600_000).toISOString(), new Date(now).toISOString()), logSightings({ recordsQuery: EXAMPLE_RECORDS, locationQuery: EXAMPLE_LOCATION }, 10)].map(dql));
  });
});
