import type { Band, TravelCase } from '../model/types';
import type { PersonDot } from '../data/result';

export const BAND: Record<Band, { color: string; label: string; mark: string; ink: string }> = {
  critical: { color: '#dc3c3d', label: 'Critical', mark: '!', ink: '#fff' },
  high: { color: '#f18a59', label: 'High', mark: '▲', ink: '#14151c' },
  medium: { color: '#fbb315', label: 'Medium', mark: '■', ink: '#14151c' },
  low: { color: '#8c92a8', label: 'Low', mark: '–', ink: '#14151c' },
};

export interface GlobeProps {
  cases: TravelCase[];
  people: PersonDot[];
  selectedId: string | null;
  onSelect?: (id: string | null) => void;
  /** Only draw the selected case */
  focusOnly?: boolean;
}

export const placeName = (c: TravelCase, end: 'from' | 'to'): string => c[end].place.city ?? c[end].place.country;
export const prefersStill = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}
