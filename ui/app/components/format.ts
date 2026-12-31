import type { SourceKind, TravelCase } from '../model/types';

export const whole = (n: number): string => Math.round(n).toLocaleString('en-US');
export const stamp = (t: number): string => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
export const clock = (t: number): string => `${new Date(t).toISOString().slice(11, 16)} UTC`;
export const gapText = (c: TravelCase): string => {
  if (c.simultaneous) return c.gapMinutes === 0 ? 'Overlapping' : 'Same time';
  const m = Math.round(c.gapMinutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
export const speedText = (c: TravelCase): string => (c.minSpeedKmh === null ? 'Same time' : `${whole(c.minSpeedKmh)} km/h`);
export const SOURCE_LABEL: Record<SourceKind, string> = {
  'rum-web': 'Web RUM', 'rum-mobile': 'Mobile RUM', 'log-login': 'Login log', 'log-transaction': 'Transaction log',
};
export const plural = (n: number, one: string, many = `${one}s`): string => `${whole(n)} ${n === 1 ? one : many}`;
/** Binary units, as Dynatrace charges per GiB. */
export const size = (bytes: number): string => {
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB'];
  const i = bytes < 1 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  const n = bytes / 1024 ** i;
  return `${n.toFixed(i && n < 10 ? 1 : 0)} ${units[i]}`;
};
