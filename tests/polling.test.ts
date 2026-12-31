import { describe, expect, it } from 'vitest';
import { isFresh, readCache, writeCache } from '../ui/app/data/cache';
import { isMoving, windowOf } from '../ui/app/data/timeframe';

const now = Date.parse('2026-12-31T12:00:00Z');

describe('kept results', () => {
  it('last for the interval and no longer', () => {
    expect(isFresh(now, 1000, now + 999)).toBe(true);
    expect(isFresh(now, 1000, now + 1000)).toBe(false);
  });
  it('are returned only for the same settings', () => {
    writeCache('slot', 'a', 42);
    expect(readCache('slot', 'a', 60_000)?.value).toBe(42);
    expect(readCache('slot', 'b', 60_000)).toBeNull();
    writeCache('slot', 'a', 42, Date.now() - 61_000);
    expect(readCache('slot', 'a', 60_000)).toBeNull();
  });
});

describe('timeframe', () => {
  it('moves with the clock when it is relative', () => {
    const f = { from: 'now()-30m', to: 'now()' };
    expect(isMoving(f)).toBe(true);
    expect(windowOf(f, now)).toEqual({ from: '2026-12-31T11:30:00.000Z', to: '2026-12-31T12:00:00.000Z' });
  });
  it('keeps a fixed period, and never ends after now', () => {
    const f = { from: '2026-12-30T00:00:00.000Z', to: '2026-12-30T06:00:00.000Z' };
    expect(isMoving(f)).toBe(false);
    expect(windowOf(f, now)).toEqual(f);
    expect(windowOf({ from: f.from, to: '2027-01-05T00:00:00.000Z' }, now).to).toBe('2026-12-31T12:00:00.000Z');
  });
  it('refuses a period that is empty or in the future', () => {
    expect(() => windowOf({ from: 'now()', to: 'now()-1h' }, now)).toThrow();
    expect(() => windowOf({ from: 'nonsense', to: 'now()' }, now)).toThrow();
  });
});
