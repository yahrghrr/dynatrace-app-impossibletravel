import { parseTimeAsTimeValue } from '@dynatrace-sdk/units';
import type { Window } from './live';

/** Dynatrace time expressions such as now()-2h, or ISO dates for a fixed period */
export interface Frame { from: string; to: string }

export const DEFAULT_TIMEFRAME: Frame = { from: 'now()-24h', to: 'now()' };
export const PRESETS: { label: string; value: Frame }[] = (
  [
    ['Last 30 minutes', '30m'], ['Last hour', '1h'], ['Last 2 hours', '2h'], ['Last 6 hours', '6h'], ['Last 12 hours', '12h'],
    ['Last 24 hours', '24h'], ['Last 3 days', '3d'], ['Last 7 days', '7d'], ['Last 30 days', '30d'],
  ] as const
).map(([label, span]) => ({ label, value: { from: `now()-${span}`, to: 'now()' } }));

export const frameId = (f: Frame): string => `${f.from}|${f.to}`;
/** A fixed period in the past always gives the same rows, so it needs no automatic refresh. */
export const isMoving = (f: Frame): boolean => f.to.includes('now');
export const hoursOf = (w: Window): number => (Date.parse(w.to) - Date.parse(w.from)) / 3_600_000;

export function windowOf(frame: Frame, now = Date.now()): Window {
  const at = (text: string) => Date.parse(parseTimeAsTimeValue(text, now)?.absoluteDate ?? '');
  const to = Math.min(at(frame.to), now);
  const from = at(frame.from);
  if (!(from < to)) throw new Error('The timeframe has to start before it ends, and before now.');
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

const KEY = 'impossible-travel.timeframe';
export function readFrame(): Frame | null {
  try {
    const f = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Frame | null;
    if (f) windowOf(f);
    return f;
  } catch {
    return null;
  }
}
/** Only a moving timeframe is kept for the next visit. A fixed one would show old data without saying so. */
export function writeFrame(f: Frame): void {
  try {
    if (isMoving(f)) localStorage.setItem(KEY, JSON.stringify(f));
  } catch {
    // Private browsing. The choice just lasts for this visit.
  }
}
