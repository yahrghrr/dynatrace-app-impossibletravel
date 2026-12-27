import type { AppResult } from '../data/result';
import { failedLogins } from './detect';
import type { Band, Settings, TravelCase } from './types';

export type RecommendationType = 'Respond' | 'Prevent' | 'Improve data' | 'Tune';
export interface Recommendation {
  id: string;
  band: Band;
  type: RecommendationType;
  title: string;
  text: string;
  where: string;
  effect: string;
  queries: ('coverage' | 'rum-sightings' | 'rum-failed-logins' | 'log')[];
}

const ORDER: Band[] = ['critical', 'high', 'medium', 'low'];
const some = (names: string[]) => [...new Set(names)].slice(0, 3).join(', ') + (new Set(names).size > 3 ? ' and others' : '');
const cases = (n: number) => `${n} case${n === 1 ? '' : 's'}`;

/** Every recommendation follows from something in the result, so an empty list means nothing was found. */
export function recommend(result: AppResult, open: TravelCase[], settings: Settings): Recommendation[] {
  const out: Recommendation[] = [];
  const critical = open.filter((c) => c.band === 'critical');
  const travel = open.filter((c) => c.rule === 'account' && (c.band === 'critical' || c.band === 'high'));
  const copied = open.filter((c) => c.parts.some((p) => p.id === 'clientChanged'));
  const vpn = result.cases.filter((c) => c.parts.some((p) => p.id === 'sameDevice') && !c.parts.some((p) => p.id === 'knownEgress'));

  if (critical.length)
    out.push({ id: 'respond', band: 'critical', type: 'Respond', title: `Protect the ${critical.length === 1 ? 'account' : `${critical.length} accounts`} with critical cases`, text: 'End active sessions, require a password reset and check what happened after sighting B.', where: some(critical.map((c) => c.to.application)), effect: cases(critical.length), queries: ['rum-sightings', 'log'] });
  if (copied.length)
    out.push({ id: 'session', band: 'high', type: 'Prevent', title: 'End a session when its browser changes', text: 'One session or device ID appeared in a different browser or system, as it would with a copied cookie.', where: some(copied.map((c) => c.to.application)), effect: cases(copied.length), queries: ['rum-sightings'] });
  if (travel.length)
    out.push({ id: 'mfa', band: 'high', type: 'Prevent', title: 'Ask for a second factor on impossible travel', text: `A sign-in that implies more than ${settings.maxSpeedKmh} km/h should not pass on a password alone.`, where: some(travel.map((c) => c.to.application)), effect: cases(travel.length), queries: ['rum-sightings', 'log'] });
  const failures = failedLogins(result.activity, settings.failedLoginLimit);
  const attackers = failures.filter((f) => f.kind === 'address');
  const guessed = failures.filter((f) => f.kind !== 'address');
  if (attackers.length)
    out.push({ id: 'guessing', band: 'high', type: 'Respond', title: 'Slow down or block addresses with many failed logins', text: `The busiest one, ${attackers[0].subject}, failed ${attackers[0].count} times. Check that it is not your own proxy first.`, where: some(attackers.map((a) => a.subject)), effect: `${attackers.reduce((n, a) => n + a.count, 0)} failed logins`, queries: ['log'] });

  if (guessed.length)
    out.push({ id: 'guessed', band: 'medium', type: 'Respond', title: 'Check accounts and devices with many failed logins', text: `The busiest one, ${guessed[0].subject}, failed ${guessed[0].count} times. Ask the user whether it was them.`, where: some(guessed.map((g) => g.subject)), effect: `${guessed.reduce((n, g) => n + g.count, 0)} failed logins`, queries: ['rum-failed-logins', 'log'] });

  for (const a of result.applications.filter((x) => x.sessions > 0 && x.coverage < 60)) {
    const share = Math.round((100 * a.withoutUser) / a.sessions);
    const noUser = share >= 20;
    out.push({ id: `coverage-${a.application}`, band: a.risk === null ? 'low' : 'medium', type: 'Improve data', title: noUser ? `Identify users on ${a.application}` : `Add locations for ${a.application}`, text: `${noUser ? `${share}% of its sessions have no user ID` : 'Most of its records have no city or coordinates'}, so a low score is weak evidence of safety.`, where: a.application, effect: `${Math.round(a.coverage)}% usable now`, queries: ['coverage', 'log'] });
  }
  const rum = result.health.find((h) => h.kind === 'rum');
  if (!rum?.records)
    out.push({ id: 'rum', band: 'medium', type: 'Improve data', title: 'Turn on Real User Monitoring with user identification', text: 'No RUM session arrived, so session jumps and device jumps cannot be found.', where: 'All applications', effect: '2 of 3 rules', queries: ['coverage'] });
  if (!result.health.some((h) => h.kind === 'login'))
    out.push({ id: 'login', band: 'medium', type: 'Improve data', title: 'Connect a login log', text: 'Without one, activity outside your frontends is missed, and so are failed logins that RUM cannot see.', where: 'Data setup', effect: 'Wider view', queries: ['rum-sightings'] });
  if (!result.health.some((h) => h.kind === 'transaction'))
    out.push({ id: 'transaction', band: 'low', type: 'Improve data', title: 'Connect a transaction log', text: 'It shows what an account did after a suspicious sign-in, and raises those cases.', where: 'Data setup', effect: 'Better ranking', queries: ['rum-sightings'] });
  if (vpn.length >= 2)
    out.push({ id: 'vpn', band: 'low', type: 'Tune', title: 'List your VPN and proxy exits', text: 'Several devices jumped with nothing else changed, which looks like VPN use.', where: some(vpn.map((c) => c.to.application)), effect: cases(vpn.length), queries: ['rum-sightings'] });
  return out.sort((a, b) => ORDER.indexOf(a.band) - ORDER.indexOf(b.band));
}
