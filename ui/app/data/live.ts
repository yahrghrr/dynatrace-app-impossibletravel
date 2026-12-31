import { detect, scoreApplications } from '../model/detect';
import type { PlaceIndex } from '../model/places';
import type { AppCoverage, Settings, Sighting } from '../model/types';
import { addLogCoverage, buildHistory, countUsersByIp, logRows, loginPages, rumCoverage, rumFailures, rumSightings, type Row } from './adapters';
import { readCache, writeCache } from './cache';
import { errorText, runDql, type QueryAnswer } from './grail';
import { LOGIN_PAGES, PEOPLE, SESSION_HOURS, coverageQuery, logHistory, logSightings, rumFailedLogins, rumHistory, rumSightingsQuery, type LogSource } from './queries';
import type { AppResult, PersonDot, QueryRun, SourceHealth } from './result';

const LOG_HISTORY_DAYS = 14;
const DAY = 86_400_000;

export interface Window { from: string; to: string }

/** `timeframe` names the choice behind the window, such as now()-2h, which stays the same while the window moves. */
export async function loadLive(timeframe: string, window: Window, sources: LogSource[], settings: Settings, places: PlaceIndex, signal: AbortSignal): Promise<AppResult> {
  const runs: QueryRun[] = [];
  const run = async (id: string, title: string, query: string, at: Window, history?: boolean): Promise<QueryAnswer> => {
    const started = Date.now();
    const base = { id, title, query, from: at.from, to: at.to, ranAt: started };
    try {
      const answer = await runDql(query, { ...at, signal });
      runs.push({ ...base, ms: Date.now() - started, rows: answer.rows.length, truncated: answer.truncated, bytes: answer.bytes, history });
      return answer;
    } catch (error) {
      if (signal.aborted) throw error;
      // One broken source must not hide the others. The error is shown with the query.
      runs.push({ ...base, ms: Date.now() - started, rows: 0, truncated: false, error: errorText(error) });
      return { rows: [], truncated: false, notes: [] };
    }
  };

  /** `text` builds the query for a window, so that a moving window does not make a new key. */
  const runHistory = async (id: string, title: string, text: (at: Window) => string, at: Window): Promise<QueryAnswer> => {
    if (settings.historyDays === 0) return { rows: [], truncated: false, notes: [] };
    const slot = `history.${id}.${timeframe}`;
    const key = `${settings.historyDays}\n${text({ from: '', to: '' })}`;
    const kept = readCache<{ run: QueryRun; answer: QueryAnswer }>(slot, key, settings.historyHours * 3_600_000);
    if (kept) {
      runs.push(kept.value.run);
      return kept.value.answer;
    }
    const answer = await run(id, title, text(at), at, true);
    const done = runs.find((r) => r.id === id);
    if (done && !done.error) writeCache(slot, key, { run: done, answer }, done.ranAt ?? undefined);
    return answer;
  };

  const start = Date.parse(window.from);
  const before = (days: number): Window => ({ from: new Date(start - days * DAY).toISOString(), to: window.from });
  const active = sources.filter((s) => s.enabled);
  const past = before(settings.historyDays);
  const sessions: Window = { from: new Date(start - SESSION_HOURS * 3_600_000).toISOString(), to: window.to };

  const [rum, coverageRows, peopleRows, rumPast, failed, pageRows, ...logs] = await Promise.all([
    run('rum-sightings', 'RUM sightings', rumSightingsQuery(sessions), window),
    run('coverage', 'Coverage', coverageQuery(sessions), window),
    run('people', 'Sessions per place', PEOPLE, window),
    runHistory('rum-history', 'RUM history', (at) => rumHistory(at.from, at.to), past),
    run('rum-failed-logins', 'RUM failed logins', rumFailedLogins(settings.loginPages, sessions), window),
    run('login-pages', 'Login pages', LOGIN_PAGES, window),
    ...active.map(async (s) => {
      const [now, earlier] = await Promise.all([
        run(`log:${s.objectId}`, s.name, logSightings(s), window),
        runHistory(`log-history:${s.objectId}`, `${s.name}, history`, () => logHistory(s), before(Math.min(LOG_HISTORY_DAYS, settings.historyDays))),
      ]);
      return { source: s, now, earlier };
    }),
  ]);

  const fromLogs = logs.map((l) => ({ ...l, parsed: logRows(l.now.rows, l.source, places) }));
  const sightings = [...rumSightings(rum.rows, places), ...fromLogs.flatMap((l) => l.parsed.sightings)];
  const allLogRows = fromLogs.flatMap((l) => l.now.rows.map((row) => ({ row, source: l.source })));
  const locatedKeys = new Set(fromLogs.flatMap((l) => l.parsed.sightings.filter((s) => s.point).map((s) => s.id)));
  const activity = [...rumFailures(failed.rows), ...fromLogs.flatMap((l) => l.parsed.activity)];
  const cases = detect(
    { sightings, activity, history: buildHistory([...rumPast.rows, ...logs.flatMap((l) => l.earlier.rows)]), usersByIp: countUsersByIp(allLogRows.map((r) => r.row)) },
    settings,
  );
  const coverage: AppCoverage[] = addLogCoverage(rumCoverage(coverageRows.rows), allLogRows, locatedKeys);
  const rumSessions = coverageRows.rows.reduce((n, r) => n + Number(r.sessions ?? 0), 0);
  const rumUsable = coverageRows.rows.reduce((n, r) => n + Number(r.usable ?? 0), 0);

  const health: SourceHealth[] = [
    { name: 'RUM events and sessions', kind: 'rum', records: rumSessions, usablePercent: rumSessions ? (100 * rumUsable) / rumSessions : 0, queryId: 'coverage', error: runs.find((r) => r.id === 'coverage')?.error },
    ...fromLogs.map((l): SourceHealth => {
      const total = l.now.rows.length;
      const usable = l.now.rows.filter((r) => typeof r.country === 'string' && r.country && r.user).length;
      return { name: l.source.name, kind: l.source.kind, records: total, usablePercent: total ? (100 * usable) / total : 0, queryId: `log:${l.source.objectId}`, error: runs.find((r) => r.id === `log:${l.source.objectId}`)?.error };
    }),
  ];
  const unmatched = new Map<string, number>();
  for (const s of sightings) if (!s.point && s.place.city) {
    const k = `${s.place.city}, ${s.place.region ? `${s.place.region}, ` : ''}${s.place.country}`;
    unmatched.set(k, (unmatched.get(k) ?? 0) + 1);
  }
  return {
    window, runs, cases, sightings, activity, coverage, health,
    applications: scoreApplications(coverage, cases),
    people: dots(peopleRows.rows, sightings, places),
    loginPages: loginPages(coverageRows.rows, pageRows.rows),
    unmatchedPlaces: [...unmatched].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    withPlace: sightings.filter((s) => s.place.city).length,
  };
}

/** RUM dots come from their own query. Log users are added per place, one for each user. */
function dots(rows: Row[], sightings: Sighting[], places: PlaceIndex): PersonDot[] {
  const out = new Map<string, PersonDot>();
  const add = (name: string, country: string, lat: number, lon: number, sessions: number) => {
    const key = `${lat.toFixed(1)}|${lon.toFixed(1)}`;
    const dot = out.get(key);
    if (dot) dot.sessions += sessions;
    else out.set(key, { name, country, lat, lon, sessions });
  };
  for (const r of rows) {
    const [city, region, country] = [r['geo.city.name'], r['geo.region.name'], r['geo.country.iso_code']].map((v) => (typeof v === 'string' ? v : ''));
    const hit = places.find({ city, region, country });
    if (hit) add(city, country, hit.lat, hit.lon, Number(r.sessions ?? 0));
  }
  const seen = new Set<string>();
  for (const s of sightings) {
    if (!s.point || !s.source.startsWith('log')) continue;
    const key = `${s.userKey}|${s.point.lat.toFixed(1)}|${s.point.lon.toFixed(1)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    add(s.place.city ?? s.place.country, s.place.country, s.point.lat, s.point.lon, 1);
  }
  return [...out.values()];
}
