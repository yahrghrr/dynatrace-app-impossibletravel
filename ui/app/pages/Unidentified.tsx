import React from 'react';
import { useNavigate } from 'react-router-dom';
import { CaseTable } from '../components/CaseTable';
import { Bar, Figure, PageHead } from '../components/parts';
import { Widget } from '../components/Widget';
import { plural, whole } from '../components/format';
import { useStore } from '../data/store';

export const Unidentified = () => {
  const { result, reviews } = useStore();
  const navigate = useNavigate();
  if (!result) return null;
  const cases = result.cases.filter((c) => !c.identified && reviews[c.id] !== 'expected');
  const apps = [...result.coverage].sort((a, b) => b.withoutUser - a.withoutUser);
  const total = apps.reduce((n, a) => n + a.sessions, 0);
  const without = apps.reduce((n, a) => n + a.withoutUser, 0);
  return (
    <>
      <PageHead title="Sessions without a user ID">Kept apart from the main results. Account travel cannot be checked here, but one device or session in two places can.</PageHead>
      <div className="grid g4">
        <Widget title="Without a user ID" queries={['coverage', 'log']} then="sessions are added up over applications."><Figure value={whole(without)} note={total ? `${Math.round((100 * without) / total)}% of all sessions` : 'no sessions'} /></Widget>
        <Widget title="Applications affected" queries={['coverage', 'log']} then="applications with at least one such session are counted."><Figure value={`${apps.filter((a) => a.withoutUser > 0).length} of ${apps.length}`} note="at least one session without an ID" /></Widget>
        <Widget title="Suspicious jumps" queries={['rum-sightings']} then="only the session and device rules are applied."><Figure value={cases.length} note={`${cases.filter((c) => c.band === 'critical').length} critical`} /></Widget>
        <Widget title="Effect on application risk" queries={['rum-sightings']} then="these cases are left out of application scores."><Figure value="None" note="never counted in those scores" /></Widget>
      </div>
      <div className="grid case">
        <div className="stack">
          <Widget title="Device and session jumps with no known user" queries={['rum-sightings', 'rum-history']} then="sessions without a user are compared by session and device only.">
            <CaseTable anonymous cases={cases} selectedId={null} onSelect={(id) => id && navigate(`/cases/${id}`)} />
          </Widget>
          <section className="card">
            <h2>What each rule needs</h2>
            <table className="plain">
              <thead><tr><th>Rule</th><th>Compares</th><th>Needs a user ID</th><th>Works on this page</th></tr></thead>
              <tbody>
                <tr><td>Account travel</td><td>Any two sightings of one user ID</td><td>Yes</td><td>No</td></tr>
                <tr><td>Device jump</td><td>Sessions from one browser or app install</td><td>No</td><td>Yes</td></tr>
                <tr><td>Session jump</td><td>Places within one RUM session</td><td>No</td><td>Yes</td></tr>
              </tbody>
            </table>
            <h2>To move sessions out of this section</h2>
            <p className="muted">After login, call <code>dynatrace.identifyUser(id)</code> on web, or its mobile equivalent. You can also fill <code>user.identifier</code> with an OpenPipeline rule. Use a stable internal ID if you can. Existing sessions stay here. A session whose ID you may not see is listed here too, and a warning at the top of the page then names the permission.</p>
          </section>
        </div>
        <Widget title="Share without a user ID" queries={['coverage', 'log']} then="the share is worked out per application.">
          {apps.length === 0 && <span className="muted">No sessions in this time window.</span>}
          {apps.map((a) => {
            const share = a.sessions ? (100 * a.withoutUser) / a.sessions : 0;
            return (
              <div key={a.application} className="app-risk">
                <div className="row"><span className="grow">{a.application}</span><span className="muted">{whole(a.withoutUser)} of {plural(a.sessions, 'session')}</span><b className="num" style={{ width: 44 }}>{share > 0 && share < 1 ? '<1' : Math.round(share)}%</b></div>
                <div className="row"><Bar value={share} label={`Sessions without a user ID in ${a.application}`} /></div>
              </div>
            );
          })}
        </Widget>
      </div>
    </>
  );
};
