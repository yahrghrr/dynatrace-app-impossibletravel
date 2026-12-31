import { Button } from '@dynatrace/strato-components/buttons';
import { MessageContainer } from '@dynatrace/strato-components/content';
import { DQLEditor } from '@dynatrace/strato-components/editors';
import { NumberInputV2, Switch, TextArea, TextInput, ToggleButtonGroup } from '@dynatrace/strato-components/forms';
import React, { useState } from 'react';
import { PageHead } from '../components/parts';
import { Widget } from '../components/Widget';
import { plural, size, stamp } from '../components/format';
import { countUsersByIp, logRows, type Row } from '../data/adapters';
import { errorText, runDql } from '../data/grail';
import { EXAMPLE_LOCATION, EXAMPLE_RECORDS, logSightings, type LogSource } from '../data/queries';
import { deleteSource, saveDetection, saveSource } from '../data/settings';
import { useStore } from '../data/store';
import { PRECISION } from '../model/scoring';
import type { Settings } from '../model/types';
import { WORKDAY_HOURS, dailyBytes } from '../model/usage';

interface Check { label: string; value: string; ok: boolean }
interface TestResult { checks: Check[]; preview: { time: string; user: string; result: string; place: string; from: string }[]; total: number }

const NEW: LogSource = { name: '', kind: 'login', recordsQuery: EXAMPLE_RECORDS, locationQuery: EXAMPLE_LOCATION, mappedUsers: false, enabled: true };
const share = (n: number, of: number) => `${of ? Math.round((100 * n) / of) : 0}%`;
const filled = (v: unknown) => typeof v === 'string' && v !== '';

const SourceEditor = ({ initial, onDone }: { initial: LogSource; onDone: () => void }) => {
  const { demo, currentWindow, places, result, reload } = useStore();
  const [draft, setDraft] = useState(initial);
  const [test, setTest] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (change: Partial<LogSource>) => setDraft((d) => ({ ...d, ...change }));

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const runTest = () => attempt(async () => {
    setTest(null);
    const { rows } = await runDql(logSightings(draft, 2000), { ...currentWindow(), maxRecords: 2000 });
    const index = await places();
    const parsed = logRows(rows, draft, index);
    const usable = rows.length - parsed.unusable;
    const count = (key: string) => rows.filter((r) => filled(r[key])).length;
    const points = logRows(rows.map((r) => ({ ...r, result: '' })), draft, index).sightings;
    const byKey = new Map(points.map((s) => [s.id, s]));
    const keys = rows.map((r) => r.join_key).filter(filled);
    const rumUsers = new Set(result?.sightings.filter((s) => s.source.startsWith('rum')).map((s) => s.userKey));
    const logUsers = new Set(points.map((s) => s.userKey));
    const oneAddress = Math.max(0, ...countUsersByIp(rows).values());
    setTest({
      total: rows.length,
      checks: [
        { label: 'Records with a user and a time', value: share(usable, rows.length), ok: rows.length > 0 && usable / rows.length > 0.8 },
        { label: 'Records with a country', value: share(count('country'), rows.length), ok: count('country') > 0 },
        { label: 'Records with a point on the globe', value: share(points.filter((s) => s.point).length, rows.length), ok: points.some((s) => s.point) },
        { label: 'Repeated join_key values', value: String(keys.length - new Set(keys).size), ok: true },
        { label: 'Most users behind one address', value: oneAddress ? String(oneAddress) : 'No ip column', ok: oneAddress < Math.max(20, logUsers.size * 0.8) },
        { label: 'Users also seen in RUM', value: rumUsers.size ? share([...logUsers].filter((u) => rumUsers.has(u)).length, logUsers.size) : 'No RUM data', ok: true },
      ],
      preview: rows.slice(0, 8).map((r: Row) => {
        const s = byKey.get(typeof r.join_key === 'string' ? r.join_key : '');
        const cell = (k: string) => (filled(r[k]) ? (r[k] as string) : '–');
        return {
          time: typeof r.time === 'string' ? stamp(Date.parse(r.time)) : '–', user: cell('user'), result: cell('result'),
          place: [r.city, r.country].filter(filled).join(', ') || '–', from: s?.point ? PRECISION[s.point.from].label : filled(r.country) ? 'Country only' : 'None',
        };
      }),
    });
  });
  const save = () => attempt(async () => {
    await saveSource({ ...draft, name: draft.name.trim() });
    reload();
    onDone();
  });
  const remove = () => attempt(async () => {
    await deleteSource(draft);
    reload();
    onDone();
  });

  return (
    <div className="grid setup">
      <div className="stack">
        <section className="card">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <div className="grow"><TextInput value={draft.name} onChange={(name) => set({ name: name ?? '' })} placeholder="Name, such as Login logs" aria-label="Name" /></div>
            <ToggleButtonGroup value={draft.kind} onChange={(kind) => set({ kind: kind as LogSource['kind'] })} aria-label="Kind of log">
              <ToggleButtonGroup.Item value="login">Logins</ToggleButtonGroup.Item>
              <ToggleButtonGroup.Item value="transaction">Transactions</ToggleButtonGroup.Item>
            </ToggleButtonGroup>
            <Switch value={draft.enabled} onChange={(enabled) => set({ enabled })}>In use</Switch>
            <Switch value={draft.mappedUsers} onChange={(mappedUsers) => set({ mappedUsers })}>User names are mapped to RUM IDs</Switch>
          </div>
        </section>
        <section className="card">
          <h2>1. Log records</h2><p className="muted">DQL that returns <code>time</code>, <code>user</code> and <code>join_key</code>. Optional: <code>result</code>, <code>app</code>, <code>ip</code></p>
          <DQLEditor value={draft.recordsQuery} onChange={(recordsQuery) => set({ recordsQuery })} aria-label="Log records query" />
        </section>
        <section className="card">
          <h2>2. Location</h2><p className="muted">DQL that returns <code>join_key</code> and <code>country</code>. Optional: <code>region</code>, <code>city</code>, <code>latitude</code>, <code>longitude</code></p>
          <DQLEditor value={draft.locationQuery} onChange={(locationQuery) => set({ locationQuery })} aria-label="Location query" />
          <p className="muted">A city is enough: the app finds its point by itself. If the location is in the same log, start with the same <code>fetch</code> and <code>filter</code>.</p>
        </section>
        <div className="row">
          <span className="muted grow">{demo ? 'Demo mode runs no queries and saves nothing. Turn it off to test and save.' : 'The app sets the time window and a read limit. The queries run with your permissions.'}</span>
          {draft.objectId && <Button color="critical" disabled={demo || busy} onClick={() => void remove()}>Remove source</Button>}
          <Button disabled={demo || busy} onClick={() => void runTest()}>Test both queries</Button>
          <Button variant="accent" color="primary" disabled={demo || busy || !draft.name.trim()} onClick={() => void save()}>Save source</Button>
        </div>
      </div>
      <div className="stack">
        {error && <MessageContainer variant="critical"><MessageContainer.Title>That did not work</MessageContainer.Title><MessageContainer.Description>{error}</MessageContainer.Description></MessageContainer>}
        <section className="card" aria-busy={busy}>
          <h2>Test result</h2>
          {!test && <span className="muted">{busy ? 'Running' : 'Not tested yet.'}</span>}
          {test && <>
            <span className="muted">{plural(test.total, 'record')} in the chosen timeframe{test.total === 2000 ? ', stopped at the test limit' : ''}</span>
            <table className="plain"><tbody>{test.checks.map((k) => <tr key={k.label}><td>{k.label}</td><td className="num">{k.value}</td><td>{k.ok ? '✓' : <b>Check this</b>}</td></tr>)}</tbody></table>
          </>}
        </section>
        {test && test.preview.length > 0 && (
          <section className="card"><h2>Preview of the joined rows</h2><div style={{ overflowX: 'auto' }}>
            <table className="plain"><thead><tr><th>Time</th><th>User</th><th>Result</th><th>Place</th><th>Point from</th></tr></thead><tbody>{test.preview.map((p, i) => <tr key={i}><td>{p.time}</td><td>{p.user}</td><td>{p.result}</td><td>{p.place}</td><td>{p.from}</td></tr>)}</tbody></table></div>
            <p className="muted">A row with only a country is shown as context and opens no case.</p></section>
        )}
      </div>
    </div>
  );
};

const LIMITS: [keyof Settings & ('maxSpeedKmh' | 'minDistanceKm' | 'overlapMinutes' | 'sharedExitUsers' | 'maxPlacesPerDay' | 'failedLoginLimit'), string][] = [
  ['maxSpeedKmh', 'Speed limit, km/h'], ['minDistanceKm', 'Shortest distance, km'], ['overlapMinutes', 'Same time, minutes'],
  ['sharedExitUsers', 'Users that make an address a shared exit'], ['maxPlacesPerDay', 'Places in a day'], ['failedLoginLimit', 'Failed logins'],
];

const LimitsEditor = ({ initial }: { initial: Settings }) => {
  const { demo, detectionObject, reload } = useStore();
  const [draft, setDraft] = useState(initial);
  const [exits, setExits] = useState(initial.knownExits.join('\n'));
  const [excluded, setExcluded] = useState(initial.excludedUsers.join('\n'));
  const [message, setMessage] = useState<string | null>(null);
  const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const save = async () => {
    try {
      await saveDetection({ ...draft, knownExits: lines(exits), excludedUsers: lines(excluded) }, detectionObject);
      setMessage(null);
      reload();
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  return (
    <section className="card">
      <h2>Limits, known exits and accounts to leave out</h2>
      <div className="grid g3">{LIMITS.map(([key, label]) => <label key={key} className="stack" style={{ gap: 4 }}><span className="muted">{label}</span><NumberInputV2 value={draft[key]} onChange={(v) => typeof v === 'number' && setDraft((d) => ({ ...d, [key]: v }))} /></label>)}</div>
      <div className="grid g2">
        <label className="stack" style={{ gap: 4 }}><span className="muted">VPN and proxy exits: provider names or IP addresses, one per line</span><TextArea value={exits} onChange={(v) => setExits(v ?? '')} rows={4} /></label>
        <label className="stack" style={{ gap: 4 }}><span className="muted">Service and shared accounts, one per line</span><TextArea value={excluded} onChange={(v) => setExcluded(v ?? '')} rows={4} /></label>
      </div>
      {message && <MessageContainer variant="critical"><MessageContainer.Title>The limits were not saved</MessageContainer.Title><MessageContainer.Description>{message}</MessageContainer.Description></MessageContainer>}
      <div><Button disabled={demo} onClick={() => void save()}>Save limits</Button></div>
    </section>
  );
};

const LoginPagesEditor = ({ initial }: { initial: Settings }) => {
  const { demo, detectionObject, reload, result } = useStore();
  const [entered, setEntered] = useState<Record<string, string>>(() => Object.fromEntries(initial.loginPages.map((p) => [p.application, p.address])));
  const [message, setMessage] = useState<string | null>(null);
  const seen = result?.loginPages ?? [];
  // An application without sessions in this time window keeps its entry.
  const rows = [...seen, ...initial.loginPages.filter((p) => !seen.some((s) => s.application === p.application)).map((p) => ({ application: p.application, found: undefined }))];
  const save = async () => {
    try {
      const loginPages = Object.entries(entered).map(([application, address]) => ({ application, address: address.trim() })).filter((p) => p.address);
      await saveDetection({ ...initial, loginPages }, detectionObject);
      setMessage(null);
      reload();
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  return (
    <Widget title="Login pages" queries={['login-pages']} then="the most used address of each application is suggested.">
      <p className="muted">The app counts failed logins in RUM when the login page opens with an error in its address, such as <code>/login?failed</code>, or comes back after itself. Enter the address, or part of it, where no page was found or the wrong one was.</p>
      {rows.length === 0 && <span className="muted">No RUM application in this time window.</span>}
      {rows.length > 0 && (
        <table className="plain"><thead><tr><th>Application</th><th>Found automatically</th><th>Use this page instead</th></tr></thead><tbody>
          {rows.map((r) => (
            <tr key={r.application}><td>{r.application}</td><td>{r.found ? <code>{r.found}</code> : <b>Not found</b>}</td>
              <td><TextInput value={entered[r.application] ?? ''} onChange={(v) => setEntered((old) => ({ ...old, [r.application]: v ?? '' }))} placeholder={r.found ? 'Leave empty to use the page found' : 'Such as /app/login'} aria-label={`Login page of ${r.application}`} /></td></tr>
          ))}
        </tbody></table>
      )}
      {message && <MessageContainer variant="critical"><MessageContainer.Title>The login pages were not saved</MessageContainer.Title><MessageContainer.Description>{message}</MessageContainer.Description></MessageContainer>}
      <div><Button disabled={demo || rows.length === 0} onClick={() => void save()}>Save login pages</Button></div>
    </Widget>
  );
};

const PollingEditor = ({ initial }: { initial: Settings }) => {
  const { demo, detectionObject, reload, result } = useStore();
  const [draft, setDraft] = useState(initial);
  const [message, setMessage] = useState<string | null>(null);
  const cost = dailyBytes(result?.runs ?? [], draft);
  const field = (key: 'refreshMinutes' | 'historyHours' | 'historyDays', text: string, max: number, min = 1) => (
    <label className="stack" style={{ gap: 4 }}><span className="muted">{text}</span><NumberInputV2 value={draft[key]} min={min} max={max} step={1} onChange={(v) => typeof v === 'number' && v >= min && v <= max && setDraft((d) => ({ ...d, [key]: Math.round(v) }))} /></label>
  );
  const save = async () => {
    try {
      await saveDetection(draft, detectionObject);
      setMessage(null);
      reload();
    } catch (e) {
      setMessage(errorText(e));
    }
  };
  return (
    <section className="card">
      <h2>Polling</h2>
      <p className="muted">Within the polling interval, the app uses the last result again when someone reopens it in the same tab or changes the time window back. <b>Refresh</b> always runs them, except the history, which has its own interval.</p>
      <div className="grid g3">
        {field('refreshMinutes', 'Polling interval, minutes', 1440)}
        <div className="stack" style={{ gap: 4 }}><span className="muted">While the app is open and visible</span><Switch value={draft.autoRefresh} onChange={(autoRefresh) => setDraft((d) => ({ ...d, autoRefresh }))}>Refresh at every interval</Switch></div>
        <div />
        {field('historyDays', 'Days of history, to tell what is new for a user (0 is off)', 30, 0)}
        {field('historyHours', 'Read the history again after, hours', 24)}
      </div>
      {demo || !result
        ? <p className="muted">Turn demo mode off to see how much data the queries read.</p>
        : <table className="plain"><tbody>
            <tr><td>Each refresh reads, in the chosen timeframe</td><td className="num">{size(cost.refresh)}</td></tr>
            <tr><td>Each read of the history</td><td className="num">{size(cost.history)}</td></tr>
            <tr><td>One tab open for {WORKDAY_HOURS} hours{draft.autoRefresh ? '' : ', without automatic refresh'}</td><td className="num"><b>about {size(cost.perDay)}</b></td></tr>
          </tbody></table>}
      {message && <MessageContainer variant="critical"><MessageContainer.Title>The polling settings were not saved</MessageContainer.Title><MessageContainer.Description>{message}</MessageContainer.Description></MessageContainer>}
      <div><Button disabled={demo} onClick={() => void save()}>Save polling</Button></div>
    </section>
  );
};

export const Setup = () => {
  const { sources, settings, demo } = useStore();
  const [chosen, setChosen] = useState<string | null>(null);
  const current = chosen === 'new' ? undefined : (sources.find((s) => s.objectId === chosen) ?? sources[0]);
  const id = current?.objectId ?? 'new';
  return (
    <>
      <PageHead title="Log sources" actions={
        <ToggleButtonGroup value={id} onChange={setChosen} aria-label="Log source">
          {sources.map((s) => <ToggleButtonGroup.Item key={s.objectId} value={s.objectId ?? ''}>{s.name}</ToggleButtonGroup.Item>)}
          <ToggleButtonGroup.Item value="new">Add source</ToggleButtonGroup.Item>
        </ToggleButtonGroup>}>
        Tell the app which logs to read and where to find their location. RUM needs no query here.
      </PageHead>
      <SourceEditor key={`${demo}-${id}-${current?.version}`} initial={current ?? NEW} onDone={() => setChosen(null)} />
      <LoginPagesEditor key={`pages-${demo}-${JSON.stringify(settings)}`} initial={settings} />
      <PollingEditor key={`polling-${demo}-${JSON.stringify(settings)}`} initial={settings} />
      <LimitsEditor key={`${demo}-${JSON.stringify(settings)}`} initial={settings} />
    </>
  );
};
