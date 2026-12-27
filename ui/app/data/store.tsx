import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SETTINGS } from '../model/scoring';
import { PlaceIndex } from '../model/places';
import type { Settings, TravelCase } from '../model/types';
import { scoreApplications } from '../model/detect';
import { DEMO_SETTINGS } from './demo';
import { errorText } from './grail';
import { loadLive } from './live';
import type { LogSource } from './queries';
import { DEMO_SOURCES, demoResult, type AppResult } from './result';
import { loadReviews, loadSettings, saveReview, type Review, type SavedSettings } from './settings';

export interface TimeRange { from: string; to: string; label: string }
export const RANGES: { id: string; label: string; hours: number }[] = [
  { id: '24h', label: 'Last 24 hours', hours: 24 },
  { id: '72h', label: 'Last 3 days', hours: 72 },
  { id: '7d', label: 'Last 7 days', hours: 168 },
];

interface Store {
  demo: boolean;
  setDemo: (on: boolean) => void;
  range: string;
  setRange: (id: string) => void;
  loading: boolean;
  error: string | null;
  settingsError: string | null;
  /** null until the first live load ends */
  result: AppResult | null;
  /** Identified cases that nobody marked as expected */
  openCases: TravelCase[];
  reviews: Record<string, Review>;
  review: (id: string, r: Review) => Promise<void>;
  sources: LogSource[];
  settings: Settings;
  detectionObject: SavedSettings['detectionObject'];
  places: () => Promise<PlaceIndex>;
  refresh: () => void;
}

const Context = createContext<Store | null>(null);
export function useStore(): Store {
  const store = useContext(Context);
  if (!store) throw new Error('useStore needs a StoreProvider');
  return store;
}

let placesPromise: Promise<PlaceIndex> | undefined;
/** The list is 3 MB, so it loads once and only when live data needs it. */
function loadPlaces(): Promise<PlaceIndex> {
  placesPromise ??= fetch('./assets/places.tsv')
    .then((r) => {
      if (!r.ok) throw new Error(`The city list could not be loaded (${r.status}).`);
      return r.text();
    })
    .then((t) => new PlaceIndex(t))
    .catch((e: unknown) => {
      placesPromise = undefined;
      throw e;
    });
  return placesPromise;
}

const MODE_KEY = 'impossible-travel.mode';
const storedMode = () => {
  try {
    return localStorage.getItem(MODE_KEY);
  } catch {
    return null;
  }
};

export const StoreProvider = ({ children }: React.PropsWithChildren) => {
  const [demo, setDemoState] = useState(() => storedMode() !== 'live');
  const [range, setRange] = useState('24h');
  const [live, setLive] = useState<AppResult | null>(null);
  const [saved, setSaved] = useState<SavedSettings>({ sources: [], detection: DEFAULT_SETTINGS });
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveReviews, setLiveReviews] = useState<Record<string, Review>>({});
  const [demoReviews, setDemoReviews] = useState<Record<string, Review>>({});
  const [tick, setTick] = useState(0);
  const demoData = useMemo(() => demoResult(), []);
  const lastRange = useRef(range);

  const setDemo = useCallback((on: boolean) => {
    setDemoState(on);
    try {
      localStorage.setItem(MODE_KEY, on ? 'demo' : 'live');
    } catch {
      // Private browsing. The choice just lasts for this visit.
    }
  }, []);

  useEffect(() => {
    if (demo) return;
    const abort = new AbortController();
    const load = async () => {
      setLoading(true);
      setError(null);
      if (lastRange.current !== range) setLive(null);
      lastRange.current = range;
      try {
        let current: SavedSettings = { sources: [], detection: DEFAULT_SETTINGS };
        setSettingsError(null);
        const [settings, reviews, places] = await Promise.all([
          loadSettings().catch((e: unknown) => {
            setSettingsError(errorText(e));
            return current;
          }),
          loadReviews().catch(() => ({})),
          loadPlaces(),
        ]);
        current = settings;
        if (abort.signal.aborted) return;
        setSaved(current);
        setLiveReviews(reviews);
        const hours = RANGES.find((r) => r.id === range)?.hours ?? 24;
        const now = Date.now();
        const window = { from: new Date(now - hours * 3_600_000).toISOString(), to: new Date(now).toISOString() };
        const next = await loadLive(window, current.sources, current.detection, places, abort.signal);
        if (!abort.signal.aborted) setLive(next);
      } catch (e) {
        if (!abort.signal.aborted) setError(errorText(e));
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => abort.abort();
  }, [demo, range, tick]);

  const reviews = demo ? demoReviews : liveReviews;
  const review = useCallback(async (id: string, r: Review) => {
    if (!demo) await saveReview(id, r);
    (demo ? setDemoReviews : setLiveReviews)((old) => ({ ...old, [id]: r }));
  }, [demo]);

  const raw = demo ? demoData : live;
  const value = useMemo<Store>(() => {
    const kept = raw?.cases.filter((c) => reviews[c.id] !== 'expected') ?? [];
    return {
      demo, setDemo, range, setRange, loading: !demo && loading, error: demo ? null : error, settingsError: demo ? null : settingsError,
      // A case marked as expected no longer counts towards its application.
      result: raw && { ...raw, applications: scoreApplications(raw.coverage, kept) },
      openCases: kept.filter((c) => c.identified),
      reviews, review,
      sources: demo ? DEMO_SOURCES : saved.sources,
      settings: demo ? DEMO_SETTINGS : saved.detection,
      detectionObject: demo ? undefined : saved.detectionObject,
      places: loadPlaces,
      refresh: () => setTick((t) => t + 1),
    };
  }, [demo, setDemo, range, loading, error, settingsError, raw, reviews, review, saved]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
};
