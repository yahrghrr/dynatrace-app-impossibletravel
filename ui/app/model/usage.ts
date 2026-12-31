import type { Settings } from './types';

export interface QueryCost { bytes?: number; history?: boolean }
export const WORKDAY_HOURS = 8;

/** What one open tab reads in a working day, from the size of the last queries. Each refresh reads the whole time window again. */
export function dailyBytes(runs: QueryCost[], s: Pick<Settings, 'refreshMinutes' | 'historyHours' | 'autoRefresh'>): { refresh: number; history: number; perDay: number } {
  const sum = (history: boolean) => runs.filter((r) => !!r.history === history).reduce((n, r) => n + (r.bytes ?? 0), 0);
  const [refresh, history] = [sum(false), sum(true)];
  const refreshes = s.autoRefresh ? Math.max(1, Math.floor((WORKDAY_HOURS * 60) / s.refreshMinutes)) : 1;
  // History is read again by the first refresh after its interval has passed.
  const reads = Math.min(refreshes, Math.max(1, Math.ceil(WORKDAY_HOURS / s.historyHours)));
  return { refresh, history, perDay: refresh * refreshes + history * reads };
}
