import React from 'react';
import { Bar, BandBadge, PageHead } from '../components/parts';
import { Widget } from '../components/Widget';
import { useStore } from '../data/store';
import { recommend } from '../model/recommend';

const TYPES = [
  ['Respond', 'An account may be in use by someone else now.'], ['Prevent', 'A control would have stopped the case.'],
  ['Improve data', 'The app cannot see enough to judge.'], ['Tune', 'A known pattern keeps raising cases.'],
];

export const Recommendations = () => {
  const { result, openCases, settings } = useStore();
  if (!result) return null;
  const list = recommend(result, openCases, settings);
  return (
    <>
      <PageHead title="Recommendations">Ordered by risk. Each one says why it appears and what it would affect.</PageHead>
      <div className="grid case" style={{ alignItems: 'start' }}>
        <div className="stack">
          {list.map((r) => (
            <Widget key={r.id} title={r.title} queries={r.queries} then="the recommendation appears when its finding is present in the result.">
              <div className="rec"><BandBadge band={r.band} /><p className="muted">{r.text}</p><div>{r.where}<div className="muted">{r.effect}</div></div><span className="tag" style={{ textAlign: 'center' }}>{r.type}</span></div>
            </Widget>
          ))}
          {list.length === 0 && <section className="card">Nothing to recommend in this time window.</section>}
        </div>
        <div className="stack">
          <Widget title="Can we trust the scores?" subtitle="Share of sessions with both a user and a location" queries={['coverage', 'log']} then="usable sessions are divided by all sessions.">
            {result.applications.length === 0 && <span className="muted">No sessions in this time window.</span>}
            {[...result.applications].sort((a, b) => b.coverage - a.coverage).map((a) => (
              <div key={a.application}><div className="row"><span className="grow">{a.application}</span><b>{Math.round(a.coverage)}%</b></div><div className="row"><Bar value={a.coverage} label={`Usable sessions in ${a.application}`} /></div></div>
            ))}
          </Widget>
          <section className="card"><h2>What each type means</h2>{TYPES.map(([t, d]) => <div key={t} className="step"><b>{t}</b><div className="muted">{d}</div></div>)}</section>
        </div>
      </div>
    </>
  );
};
