import { Button } from '@dynatrace/strato-components/buttons';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CaseTable } from '../components/CaseTable';
import { Globe } from '../components/Globe';
import { BAND } from '../components/globe-shared';
import { Bar, BandBadge, Figure } from '../components/parts';
import { Widget } from '../components/Widget';
import { plural, speedText, whole } from '../components/format';
import { useStore } from '../data/store';
import { MIN_USERS_FOR_APP_SCORE } from '../model/scoring';
import type { ApplicationScore, Band } from '../model/types';

const DETECT = 'the app places each sighting, compares neighbours by session, device and user, and scores the trips that are too fast.';

const appNote = (a: ApplicationScore) =>
  `${plural(a.cases, 'case')}, ${Math.round(a.coverage)}% of sessions usable${
    a.risk === null ? `: fewer than ${MIN_USERS_FOR_APP_SCORE} identified users` : a.coverage < 60 ? ': low coverage' : ''}`;

export const Overview = () => {
  const { result, openCases, settings } = useStore();
  const [selected, setSelected] = useState<string | null>(null);
  const navigate = useNavigate();
  if (!result) return null;
  const { applications, people } = result;
  const count = (b: Band) => openCases.filter((c) => c.band === b).length;
  const scored = applications.filter((a) => a.risk !== null).length;
  const users = applications.reduce((n, a) => n + a.identifiedUsers, 0);
  const fastest = openCases.filter((c) => c.minSpeedKmh !== null).sort((a, b) => b.minSpeedKmh! - a.minSpeedKmh!)[0];
  return (
    <>
      <div className="grid overview">
        <div className="stack">
          <Widget title="Open cases" queries={['rum-sightings', 'log']} then={DETECT}><Figure value={openCases.length} note={`${count('critical')} critical, ${count('high')} high`} /></Widget>
          <Widget title="Applications scored" queries={['coverage', 'log']} then="applications with too few identified users are left out."><Figure value={`${scored} of ${applications.length}`} note={`${applications.length - scored} with too few identified users`} /></Widget>
          <Widget title="Identified users" queries={['coverage', 'log']} then="users are added up over applications."><Figure value={whole(users)} note="sum over applications" /></Widget>
          <Widget title="Fastest implied trip" queries={['rum-sightings', 'log']} then={DETECT}><Figure value={fastest ? speedText(fastest) : '–'} note={`limit ${whole(settings.maxSpeedKmh)} km/h`} /></Widget>
        </div>
        <Widget bleed title="Where people are" subtitle={selected ? 'Select the empty space around the globe to go back' : 'Drag to turn, select an arc to focus'}
          queries={['people', 'rum-sightings', 'log']} then={`city names are matched to the built-in city list, and ${DETECT}`}>
          <Globe cases={openCases} people={people} selectedId={selected} onSelect={setSelected} />
          <div className="legend">
            <span><span className="dot" />Users</span>
            {(Object.keys(BAND) as Band[]).map((b) => <BandBadge key={b} band={b} />)}
          </div>
        </Widget>
        <Widget title="Application risk" subtitle="Higher is worse" queries={['coverage', 'rum-sightings', 'log']} then="each user's worst case counts once, as risk times confidence, per 1,000 identified users.">
          <div>
            {applications.length === 0 && <span className="muted">No application data in this time window.</span>}
            {applications.slice(0, 8).map((a) => (
              <div key={a.application} className="app-risk">
                <div className="row"><strong className="grow">{a.application}</strong>{a.band ? <BandBadge band={a.band} /> : <span className="muted">Not scored</span>}<b className="num" style={{ width: 28 }}>{a.risk ?? '–'}</b></div>
                <div className="row"><Bar value={a.risk ?? 0} color={a.band ? BAND[a.band].color : undefined} label={`Risk of ${a.application}`} /></div>
                <div className="muted">{appNote(a)}</div>
              </div>
            ))}
          </div>
        </Widget>
      </div>
      <Widget title="Cases to review" subtitle="Select a row to see the trip on the globe" queries={['rum-sightings', 'log', 'rum-history']} then={DETECT}>
        <CaseTable cases={openCases} selectedId={selected} onSelect={setSelected} />
        {selected && <div><Button variant="accent" color="primary" onClick={() => navigate(`/cases/${selected}`)}>Open this case</Button></div>}
      </Widget>
    </>
  );
};
