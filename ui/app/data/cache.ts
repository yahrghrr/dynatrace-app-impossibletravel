import { getCurrentUserDetails } from '@dynatrace-sdk/app-environment';

/**
 * Keeps query results for the polling interval, so that opening the app again or changing the time
 * window back runs no queries. Results name users, so they stay in this browser tab, are kept apart
 * per viewer, and go away when the tab closes.
 */
const PREFIX = 'impossible-travel.cache.';
interface Entry<T> { at: number; key: string; value: T }
const memory = new Map<string, Entry<unknown>>();

const viewer = (): string => {
  try {
    return getCurrentUserDetails().id;
  } catch {
    return '';
  }
};

export const isFresh = (at: number, maxAgeMs: number, now = Date.now()): boolean => at <= now && now - at < maxAgeMs;

/** `slot` holds one value at a time. It is returned only for the same `key` and within `maxAgeMs`. */
export function readCache<T>(slot: string, key: string, maxAgeMs: number): { at: number; value: T } | null {
  const full = `${viewer()}\n${key}`;
  let entry = memory.get(slot) as Entry<T> | undefined;
  if (!entry) {
    try {
      const text = sessionStorage.getItem(PREFIX + slot);
      if (text) entry = JSON.parse(text) as Entry<T>;
    } catch {
      return null;
    }
  }
  return entry?.key === full && isFresh(entry.at, maxAgeMs) ? { at: entry.at, value: entry.value } : null;
}

export function writeCache(slot: string, key: string, value: unknown, at = Date.now()): void {
  const entry = { at, key: `${viewer()}\n${key}`, value };
  memory.set(slot, entry);
  try {
    sessionStorage.setItem(PREFIX + slot, JSON.stringify(entry));
  } catch {
    // The tab's storage is full, so older results make room. Without storage, this one lasts until the page reloads.
    try {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
      sessionStorage.setItem(PREFIX + slot, JSON.stringify(entry));
    } catch {
      return;
    }
  }
}
