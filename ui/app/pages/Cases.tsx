import { sendIntent } from '@dynatrace-sdk/navigation';
import { Button } from '@dynatrace/strato-components/buttons';
import { MessageContainer } from '@dynatrace/strato-components/content';
import { ToggleButtonGroup } from '@dynatrace/strato-components/forms';
import React, { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CaseTable } from '../components/CaseTable';
import { Globe } from '../components/Globe';
import { placeName } from '../components/globe-shared';
import { Bar, BandBadge, PageHead } from '../components/parts';
import { Widget } from '../components/Widget';
import { SOURCE_LABEL, gapText, plural, speedText, stamp, whole } from '../components/format';
import { errorText } from '../data/grail';
import type { Review } from '../data/settings';
import { useStore } from '../data/store';
import { PRECISION, RULES } from '../model/scoring';
import type { Sighting, TravelCase } from '../model/types';

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const Evidence = ({ c }: { c: TravelCase }) => {
  const { demo, result } = useStore();
  const rows: [string, (s: TravelCase['from']) => string][] = [
    ['Seen', (s) => (s.firstSeen === s.lastSeen ? stamp(s.firstSeen) : `${stamp(s.firstSeen)} to ${stamp(s.lastSeen).slice(11)}`)],
    ['Source', (s) => `${SOURCE_LABEL[s.source]}${s.sourceName === 'RUM' ? '' : `, ${s.sourceName}`}`],
    ['Place', (s) => [s.place.city, s.place.region, s.place.country].filter(Boolean).join(', ')],
    ['Point from', (s) => `${PRECISION[s.point.from].label}, ±${s.point.radiusKm} km`],
    ['Client', (s) => [s.browser, s.os].filter(Boolean).join(' on ') || 'Not recorded'],
    ['Network', (s) => [s.isp, s.ip].filter(Boolean).join(', ') || 'Not recorded'],
    ['Records', (s) => whole(s.records)],
  ];
  const open = (s: Sighting) => {
    const source = result?.runs.find((r) => r.id.startsWith('log:') && r.title === s.sourceName);
    const query = s.sessionId
      ? `fetch user.events\n| filter dt.rum.session.id == ${quote(s.sessionId)}\n| sort start_time asc`
      : `${source?.query ?? ''}\n| filter join_key == ${quote(s.id)}`;
    sendIntent({ 'dt.query': query, 'dt.timeframe': { from: new Date(s.firstSeen - 3_600_000).toISOString(), to: new Date(s.lastSeen + 3_600_000).toISOString() } }, { recommendedAppId: 'dynatrace.notebooks', recommendedIntentId: 'view-query' });
  };
  return (
    <>
      <table className="plain">
        <thead><tr><th /><th>A: {placeName(c, 'from')}</th><th>B: {placeName(c, 'to')}</th></tr></thead>
        <tbody>
          {rows.map(([label, of]) => <tr key={label}><td className="muted">{label}</td><td>{of(c.from)}</td><td>{of(c.to)}</td></tr>)}
          <tr><td className="muted">Around B</td><td /><td>{plural(c.failedLoginsBefore, 'failed login')} in the hour before, {plural(c.sensitiveAfter, 'transaction')} in the hour after</td></tr>
        </tbody>
      </table>
      {c.occurrences > 1 && <span className="muted">This user moved between these two places {c.occurrences} times. The worst one is shown.</span>}
      <div className="row">
        <Button disabled={demo} onClick={() => open(c.from)}>Open records of A</Button>
        <Button disabled={demo} onClick={() => open(c.to)}>Open records of B</Button>
      </div>
    </>
  );
};

const Verdict = ({ c }: { c: TravelCase }) => {
  const { reviews, review } = useStore();
  const [error, setError] = useState<string | null>(null);
  const change = async (value: string) => {
    setError(null);
    try {
      await review(c.id, value as Review);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <div className="row">
        <span className="muted grow">Your verdict</span>
        <ToggleButtonGroup value={reviews[c.id] ?? 'open'} onChange={(v) => void change(v)} aria-label="Verdict">
          <ToggleButtonGroup.Item value="open">Open</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="expected">Expected</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="confirmed">Confirmed</ToggleButtonGroup.Item>
        </ToggleButtonGroup>
      </div>
      {error && <MessageContainer variant="critical"><MessageContainer.Title>The verdict was not saved</MessageContainer.Title><MessageContainer.Description>{error}</MessageContainer.Description></MessageContainer>}
    </>
  );
};

export const Cases = () => {
  const { result, settings, reviews } = useStore();
  const { id } = useParams();
  const navigate = useNavigate();
  if (!result) return null;
  const all = result.cases;
  const identified = all.filter((c) => c.identified);
  const c = all.find((x) => x.id === id) ?? identified[0];
  if (!c) return <PageHead title="Cases">No account, session or device was in two places too far apart in this time window.</PageHead>;
  const sum = c.parts.reduce((n, p) => n + p.points, 0);
  const user = c.to.userKey ?? c.from.userKey;
  return (
    <>
      <div className="grid case">
        <div className="stack">
        <Widget bleed title={`${placeName(c, 'from')} to ${placeName(c, 'to')}`} subtitle={`${RULES[c.rule]}: ${user ?? 'no known user'} in ${c.to.application}`}
          queries={['rum-sightings', 'log']} then="the two sightings of this case are taken from these rows, matched by session, device or user.">
          <Globe cases={[c]} people={[]} selectedId={c.id} focusOnly />
          <div className="facts">
            <div>Distance<b>{whole(c.distanceKm)} km</b></div>
            <div>Gap between sightings<b>{gapText(c)}</b></div>
            <div>Slowest possible speed<b>{speedText(c)}</b></div>
            <div>Fastest realistic trip<b>{(c.minDistanceKm / settings.maxSpeedKmh).toFixed(1)} h</b></div>
          </div>
        </Widget>
        <Widget title="Evidence" queries={['rum-sightings', 'log', 'rum-history', 'rum-failed-logins']} then="records of one stay are merged, and the two stays are shown side by side."><Evidence c={c} /></Widget>
        </div>
        <div className="stack">
          <Widget title="Risk" queries={['rum-sightings', 'log', 'rum-history', 'rum-failed-logins']} then="speed points and evidence are added up, and kept between 0 and 100.">
            <div className="row" style={{ gap: 24 }}><div className="big" style={{ fontSize: 52 }}>{c.risk}</div><div><BandBadge band={c.band} /><div className="muted">Confidence {c.confidence}%: how far to trust the location and identity data</div></div></div>
            <Verdict c={c} />
          </Widget>
          <Widget title="Why this score" queries={['rum-sightings', 'log', 'rum-history', 'rum-failed-logins', 'log-history']} then="each line is one weight from the Technical design page.">
            <div>
              {c.parts.map((p) => (
                <div key={p.id} className="score"><span>{p.label}</span><Bar value={(Math.abs(p.points) / 60) * 100} color={p.points < 0 ? '#0aac23' : undefined} label={p.label} /><b className="num">{p.points > 0 ? '+' : '−'}{Math.abs(p.points)}</b></div>
              ))}
            </div>
            <div className="row"><strong className="grow">Total{sum !== c.risk ? ', kept between 0 and 100' : ''}</strong><b>{c.risk}</b></div>
          </Widget>
        </div>
      </div>
      <Widget title="All cases" subtitle={`${plural(identified.length, 'case')} with a known user, ${identified.filter((x) => reviews[x.id] === 'expected').length} marked as expected`} queries={['rum-sightings', 'log', 'rum-history']} then="cases are ordered by risk, then confidence.">
        <CaseTable cases={identified} selectedId={c.id} onSelect={(next) => next && navigate(`/cases/${next}`)} />
      </Widget>
    </>
  );
};
