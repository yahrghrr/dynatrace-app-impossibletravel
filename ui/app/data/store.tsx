import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SETTINGS } from '../model/scoring';
import { PlaceIndex } from '../model/places';
import type { Settings, TravelCase } from '../model/types';
import { scoreApplications } from '../model/detect';
import { DEMO_SETTINGS } from './demo';
import { readCache, writeCache } from './cache';
import { errorText } from './grail';
import { loadLive, type Window } from './live';
import type { LogSource } from './queries';
import { DEFAULT_TIMEFRAME, frameId, isMoving, readFrame, windowOf, writeFrame, type Frame } from './timeframe';
import { DEMO_SOURCES, demoResult, type AppResult } from './result';
import { loadReviews, loadSettings, saveReview, type Review, type SavedSettings } from './settings';

interface Store {
  demo: boolean;
  setDemo: (on: boolean) => void;
  frame: Frame;
  setFrame: (frame: Frame) => void;
  /** The chosen timeframe as of now */
  currentWindow: () => Window;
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
  /** Runs the queries now, whatever the age of the result */
  refresh: () => void;
  /** Reads the settings again. Queries run only if a setting that changes the result has changed */
  reload: () => void;
  /** When the next automatic refresh is due, or null if it is off */
  nextRefresh: number | null;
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
  const [frame, setFrameState] = useState<Frame>(() => readFrame() ?? DEFAULT_TIMEFRAME);
  const [live, setLive] = useState<AppResult | null>(null);
  const [saved, setSaved] = useState<SavedSettings>({ sources: [], detection: DEFAULT_SETTINGS });
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveReviews, setLiveReviews] = useState<Record<string, Review>>({});
  const [demoReviews, setDemoReviews] = useState<Record<string, Review>>({});
  const [tick, setTick] = useState(0);
  const demoData = useMemo(() => demoResult(), []);
  const lastFrame = useRef(frame);
  const force = useRef(false);
  /** The end of the last attempt, so that a failing load waits for the interval too */
  const [checkedAt, setCheckedAt] = useState(0);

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
      const forced = force.current;
      force.current = false;
      setLoading(true);
      setError(null);
      if (lastFrame.current !== frame) setLive(null);
      lastFrame.current = frame;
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
        const now = Date.now();
        const window = windowOf(frame, now);
        const { refreshMinutes } = current.detection;
        // How often to query does not change what the queries return.
        const key = JSON.stringify([current.sources, { ...current.detection, refreshMinutes: 0, autoRefresh: false, historyHours: 0 }]);
        const kept = forced ? null : readCache<AppResult>(`result.${frameId(frame)}`, key, refreshMinutes * 60_000);
        if (kept) {
          setLive(kept.value);
          setCheckedAt(kept.at);
          return;
        }
        const next = await loadLive(frameId(frame), window, current.sources, current.detection, places, abort.signal);
        if (abort.signal.aborted) return;
        setLive(next);
        setCheckedAt(now);
        if (!next.runs.some((r) => r.error)) writeCache(`result.${frameId(frame)}`, key, next, now);
      } catch (e) {
        if (!abort.signal.aborted) {
          setError(errorText(e));
          setCheckedAt(Date.now());
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => abort.abort();
  }, [demo, frame, tick]);

  const setFrame = useCallback((next: Frame) => {
    setFrameState(next);
    writeFrame(next);
  }, []);
  const refresh = useCallback(() => {
    force.current = true;
    setTick((t) => t + 1);
  }, []);
  const { autoRefresh, refreshMinutes } = saved.detection;
  const nextRefresh = !demo && autoRefresh && checkedAt && isMoving(frame) ? checkedAt + refreshMinutes * 60_000 : null;
  useEffect(() => {
    if (nextRefresh === null || loading) return;
    // A hidden tab runs nothing. It catches up when someone looks at it again.
    const check = () => {
      if (!document.hidden && Date.now() >= nextRefresh) refresh();
    };
    const timer = setInterval(check, 5_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [nextRefresh, loading, refresh]);

  const reviews = demo ? demoReviews : liveReviews;
  const review = useCallback(async (id: string, r: Review) => {
    if (!demo) await saveReview(id, r);
    (demo ? setDemoReviews : setLiveReviews)((old) => ({ ...old, [id]: r }));
  }, [demo]);

  const raw = demo ? demoData : live;
  const value = useMemo<Store>(() => {
    const kept = raw?.cases.filter((c) => reviews[c.id] !== 'expected') ?? [];
    return {
      demo, setDemo, frame, setFrame, currentWindow: () => windowOf(frame), loading: !demo && loading, error: demo ? null : error, settingsError: demo ? null : settingsError,
      // A case marked as expected no longer counts towards its application.
      result: raw && { ...raw, applications: scoreApplications(raw.coverage, kept) },
      openCases: kept.filter((c) => c.identified),
      reviews, review,
      sources: demo ? DEMO_SOURCES : saved.sources,
      settings: demo ? DEMO_SETTINGS : saved.detection,
      detectionObject: demo ? undefined : saved.detectionObject,
      places: loadPlaces,
      refresh,
      reload: () => setTick((t) => t + 1),
      nextRefresh,
    };
  }, [demo, setDemo, frame, setFrame, loading, error, settingsError, raw, reviews, review, saved, refresh, nextRefresh]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
};
