import React, { useMemo } from 'react';
import { PageHead } from '../components/parts';
import { placeName } from '../components/globe-shared';
import { gapText, speedText, whole } from '../components/format';
import { demoResult } from '../data/result';
import { useStore } from '../data/store';
import { EVIDENCE, IDENTITY, MIN_USERS_FOR_APP_SCORE, PRECISION } from '../model/scoring';

const STEPS = [
  ['1. Collect', 'RUM events, RUM sessions, and login or transaction logs, for the time window. Synthetic tests and robots are left out.'],
  ['2. Locate', 'Mobile GPS, then coordinates from a log query, then the city matched in the built-in list of 112,320 places.'],
  ['3. Compare', 'Each stay is tested against the next one, and any it overlaps, by session, then device, then user.'],
  ['4. Score', 'The slowest speed that could explain both stays, then evidence for and against.'],
  ['5. Explain', 'Every input, weight and query is shown, with a confidence next to the risk.'],
];
const FIELDS = [
  ['User', 'user.identifier', 'user'], ['Session or record', 'dt.rum.session.id', 'join_key'], ['Device', 'dt.rum.instance.id, os.name, browser.name', '–'],
  ['Time', 'start_time, end_time', 'time'], ['Place', 'geo.city.name, geo.region.name, geo.country.iso_code', 'city, region, country'],
  ['Coordinates', 'geo.location.latitude, geo.location.longitude (mobile)', 'latitude, longitude'], ['Network', 'client.isp', 'ip'],
  ['Application', 'frontend.name', 'app'], ['Outcome', '–', 'result'], ['Tampering', 'device.is_rooted, browser.is_webdriver', '–'],
];

export const Technical = () => {
  const { settings } = useStore();
  // Always the same invented case, worked out by the live code, so that anyone can follow the sums.
  const c = useMemo(() => demoResult().cases[0], []);
  const speed = c.parts[0].points;
  const example = [
    ['Distance', `${whole(c.distanceKm)} km`], ['Minus error radii', `${c.from.point.radiusKm} + ${c.to.point.radiusKm} km`], ['Shortest distance', `${whole(c.minDistanceKm)} km`],
    ['Time between', gapText(c)], ['Slowest possible speed', speedText(c)], ['Times the 900 km/h limit', (c.minSpeedKmh! / 900).toFixed(1)],
    ['Speed points (40 to 60)', String(speed)], ['Evidence points', `+${c.risk - speed}`], ['Risk', String(c.risk)],
    ['Confidence', `${c.confidence}% = 0.8 × 0.9 × 0.99`],
  ];
  return (
    <>
      <PageHead title="How the assessment works">Every rule, weight and data field behind a score, with one case worked through. The numbers on this page come from the code that scores your data.</PageHead>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>{STEPS.map(([t, d]) => <section key={t} className="card"><b>{t}</b><p className="muted">{d}</p></section>)}</div>
      <div className="grid g3">
        <section className="card"><h2>Worked example: {placeName(c, 'from')} to {placeName(c, 'to')}</h2><p className="muted">Invented data, with the default limits.</p>
          <table className="plain"><tbody>{example.map(([k, v]) => <tr key={k}><td className="muted">{k}</td><td className="num"><b>{v}</b></td></tr>)}</tbody></table></section>
        <section className="card"><h2>Evidence weights</h2>
          <table className="plain"><tbody>{Object.values(EVIDENCE).map((e) => <tr key={e.label}><td>{e.label}<div className="muted">{e.detail}</div></td><td className="num"><b>{e.points > 0 ? '+' : '−'}{Math.abs(e.points)}</b></td></tr>)}</tbody></table>
          <p className="muted">These weights are starting assumptions. They have not been tuned on confirmed cases yet.</p></section>
        <div className="stack">
          <section className="card"><h2>Limits in use</h2><table className="plain"><tbody>
            <tr><td>Speed that counts as impossible</td><td className="num">{whole(settings.maxSpeedKmh)} km/h</td></tr>
            <tr><td>Shortest distance</td><td className="num">{whole(settings.minDistanceKm)} km</td></tr>
            <tr><td>Counts as the same time</td><td className="num">{settings.overlapMinutes} min</td></tr>
            <tr><td>Users that make an address a shared exit</td><td className="num">{settings.sharedExitUsers}</td></tr>
          </tbody></table></section>
          <section className="card"><h2>Location sources</h2><table className="plain"><thead><tr><th>Source</th><th className="num">Radius</th><th className="num">Quality</th></tr></thead><tbody>
            {Object.values(PRECISION).map((p) => <tr key={p.label}><td>{p.label}</td><td className="num">{p.radiusKm} km</td><td className="num">{p.quality}</td></tr>)}
            <tr><td>Country only, or an ambiguous city</td><td className="num" colSpan={2}>Opens no case</td></tr></tbody></table></section>
          <section className="card"><h2>Identity match</h2><table className="plain"><tbody>{Object.values(IDENTITY).map((i) => <tr key={i.label}><td>{i.label}</td><td className="num">{i.quality.toFixed(1)}</td></tr>)}</tbody></table></section>
        </div>
      </div>
      <div className="grid g2">
        <section className="card"><h2>Formulas</h2>
          <pre>{`speed points = 40 + 20 × min(1, log2(speed ÷ limit) ÷ 3)
risk         = speed points + evidence, kept between 0 and 100
confidence   = lower location quality × identity match
               × (1 − both radii ÷ distance)

exposure     = sum over users of their worst risk × confidence
rate         = 1000 × exposure ÷ identified users
app score    = 100 × (1 − e^(−rate))`}</pre>
          <p className="muted">Bands: critical from 80, high from 60, medium from 40. An application with fewer than {MIN_USERS_FOR_APP_SCORE} identified users is not scored. Cases marked as expected, and cases without a user, do not count.</p></section>
        <section className="card"><h2>Fields read</h2><table className="plain"><thead><tr><th>Purpose</th><th>RUM field</th><th>Column of your log query</th></tr></thead><tbody>{FIELDS.map(([p, r, l]) => <tr key={p}><td>{p}</td><td><code>{r}</code></td><td><code>{l}</code></td></tr>)}</tbody></table></section>
      </div>
      <div className="grid g3">
        <section className="card"><b>How a city becomes a point</b><p className="muted">Web RUM names a city but gives no coordinates. The app carries a public list from GeoNames (CC BY 4.0) with every place above 1,000 people, and matches country, region and city in your browser. If a name could mean two places far apart, the sighting gets no point, because a wrong guess could invent a trip.</p></section>
        <section className="card"><b>What lowers confidence</b><p className="muted">A wide location error, a user matched across systems by a mapping, a session without a user, or two points that are close compared with their error.</p></section>
        <section className="card"><b>What the score cannot prove</b><p className="muted">It shows that two sightings do not fit one traveller. It does not show who was at the keyboard, and an unlisted VPN can look the same. A RUM case can appear as soon as the events of an open session carry the user ID. If only the session record holds it, the case appears after the session has ended.</p></section>
      </div>
    </>
  );
};
