import React from 'react';
import { Bar, BandBadge, PageHead } from '../components/parts';
import { Widget } from '../components/Widget';
import { plural, whole } from '../components/format';
import { useStore } from '../data/store';
import { failedLogins, manyPlaces, withoutFrontend } from '../model/detect';
import type { Band } from '../model/types';

const PLANNED = [
  ['Outdated app version', 'RUM', 'Share of users below the minimum version you support.'],
  ['Unusual transactions', 'Logs', 'Repeats to one recipient, or a recipient on your watch list.'],
  ['Staff activity out of hours', 'RUM and logs', 'Judged in the local time of the assigned site. Needs a site list.'],
  ['Staff away from assigned site', 'RUM and logs', 'Session location compared with the assigned site. Needs a site list.'],
];

export const Signals = () => {
  const { result, openCases, settings } = useStore();
  if (!result) return null;
  const places = manyPlaces(result.sightings, settings.maxPlacesPerDay);
  const failures = failedLogins(result.activity, settings.failedLoginLimit);
  const users = failures.filter((f) => f.kind === 'user');
  const addresses = failures.filter((f) => f.kind === 'address');
  const devices = failures.filter((f) => f.kind === 'device');
  const backend = withoutFrontend(result.sightings);
  const hasRum = result.sightings.some((s) => s.source.startsWith('rum'));
  const critical = openCases.filter((c) => c.band === 'critical').length;
  const top = failures[0];
  const cards: { title: string; band: Band | null; value: string; text: string; detail: string; queries: React.ComponentProps<typeof Widget>['queries']; then: string }[] = [
    { title: 'Impossible travel', band: critical ? 'critical' : openCases[0]?.band ?? null, value: plural(openCases.length, 'case'), text: 'One account, device or session in two places too far apart.', detail: `${critical} critical`, queries: ['rum-sightings', 'log'], then: 'see the Cases page for each trip.' },
    { title: 'Too many places in a day', band: places.length ? 'medium' : null, value: plural(places.length, 'user'), text: `More than ${settings.maxPlacesPerDay} places in one day, even if each trip was possible.`, detail: places[0] ? `${places[0].userKey}: ${places[0].places.slice(0, 6).join(', ')}` : 'Nobody is over the limit', queries: ['rum-sightings', 'log'], then: 'places closer than 100 km count as one, and distinct places are counted per user and UTC day.' },
    { title: 'Repeated failed logins', band: addresses.length ? 'high' : failures.length ? 'medium' : null, value: `${plural(users.length, 'user')}, ${plural(addresses.length, 'address', 'addresses')}${devices.length ? `, ${plural(devices.length, 'device')}` : ''}`, text: `At least ${settings.failedLoginLimit} failures in the time window, for one user, from one address, or on one device where nobody logged in.`, detail: top ? `Most: ${top.count} for ${top.subject}` : 'Nothing over the limit', queries: ['rum-failed-logins', 'log'], then: 'failures are counted per user and per address, or per device if a RUM session has no user. If RUM and a log report the same user, the larger count is used.' },
    { title: 'Backend activity without a frontend', band: backend.length ? 'medium' : null, value: hasRum ? plural(backend.length, 'user') : 'Needs RUM', text: 'Log activity by users who have no RUM session.', detail: hasRum ? (backend.slice(0, 3).join(', ') || 'Every log user also has a RUM session') : 'There is no RUM data to compare with', queries: ['rum-sightings', 'log'], then: 'log users without any RUM session in the time window are counted.' },
  ];
  return (
    <>
      <PageHead title="Risk signals">Impossible travel sits beside related signals. Each one names the data it needs.</PageHead>
      <div className="grid g4">
        {cards.map((s) => (
          <Widget key={s.title} className="signal" title={s.title} queries={s.queries} then={s.then}>
            {s.band ? <BandBadge band={s.band} /> : <span className="muted">Nothing found</span>}
            <p className="muted">{s.text}</p>
            <div className="big">{s.value}</div>
            <div className="muted">{s.detail}</div>
          </Widget>
        ))}
      </div>
      <Widget title="Data sources in use" queries={['coverage', 'log']} then="records with both a user and a location are counted as usable.">
        <div className="grid g3">
          {result.health.map((h) => (
            <div key={h.queryId} className="stack" style={{ gap: 6 }}>
              <div className="row"><strong className="grow">{h.name}</strong><span className="muted">{h.error ? 'Query failed' : h.records ? plural(h.records, h.kind === 'rum' ? 'session' : 'record') : 'No data'}</span></div>
              <div className="row"><Bar value={h.usablePercent} label={`Usable share of ${h.name}`} /></div>
              <span className="muted">{h.error ?? (h.records ? `${Math.round(h.usablePercent)}% have a user and a location` : 'Nothing arrived in this time window')}</span>
            </div>
          ))}
        </div>
        {result.unmatchedPlaces.length > 0 && (
          <p className="muted">{`${whole(result.unmatchedPlaces.reduce((n, u) => n + u.count, 0))} of ${whole(result.withPlace)} sightings name a city that is not in the city list or could mean two places, so they have no point: ${result.unmatchedPlaces.slice(0, 5).map((u) => u.name).join('; ')}.`}</p>
        )}
      </Widget>
      <PageHead title="Planned signals">These need more settings or fields, and are not measured yet.</PageHead>
      <div className="grid g4">
        {PLANNED.map(([title, data, text]) => (
          <section key={title} className="card"><div className="row"><h2 className="grow">{title}</h2><span className="tag">Planned</span></div><p className="muted">{text}</p><span className="muted">Uses {data}</span></section>
        ))}
      </div>
    </>
  );
};
