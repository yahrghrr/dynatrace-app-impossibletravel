import { haversineKm } from './scoring';
import type { Place } from './types';

interface Candidate {
  region: string;
  lat: number;
  lon: number;
  population: number;
}

/** Names that IP location services use and the GeoNames main name does not. Folded, per country. */
const ALIASES: Record<string, string> = {
  'us|new york': 'new york city', 'us|washington d c': 'washington', 'us|saint louis': 'st louis',
  'de|frankfurt': 'frankfurt am main', 'in|bangalore': 'bengaluru', 'in|bombay': 'mumbai', 'in|calcutta': 'kolkata',
  'in|madras': 'chennai', 'in|gurgaon': 'gurugram', 'ua|kiev': 'kyiv', 'vn|saigon': 'ho chi minh city', 'vn|ha noi': 'hanoi',
  'my|penang': 'george town', 'my|malacca': 'malacca', 'my|johor bharu': 'johor bahru', 'kr|soul': 'seoul',
  'mx|ciudad de mexico': 'mexico city', 'br|sampa': 'sao paulo', 'pl|warszawa': 'warsaw', 'de|munchen': 'munich',
  'de|koln': 'cologne', 'at|wien': 'vienna', 'it|milano': 'milan', 'it|roma': 'rome', 'ch|geneve': 'geneva',
  'be|bruxelles': 'brussels', 'dk|kobenhavn': 'copenhagen', 'cz|praha': 'prague', 'pt|lisboa': 'lisbon',
};

export const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ø/g, 'o').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/ß/g, 'ss').replace(/æ/g, 'ae')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

let countryCodes: Map<string, string> | undefined;
/** Folded English country names and their codes. */
export function countryNames(): Map<string, string> {
  if (!countryCodes) {
    countryCodes = new Map();
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const name = names.of(code);
        // Retired codes share a name with their successor, so the first assigned code wins.
        if (name && !countryCodes.has(fold(name))) countryCodes.set(fold(name), code);
      }
    for (const [name, code] of [['united states of america', 'US'], ['usa', 'US'], ['uk', 'GB'], ['great britain', 'GB'], ['russian federation', 'RU'], ['turkey', 'TR'], ['viet nam', 'VN'], ['republic of korea', 'KR'], ['korea', 'KR'], ['united kingdom', 'GB'], ['germany', 'DE'], ['france', 'FR'], ['hong kong', 'HK'], ['macau', 'MO'], ['myanmar', 'MM'], ['czech republic', 'CZ']])
      countryCodes.set(name, code);
  }
  return countryCodes;
}

/** Accepts a two-letter code or an English country name. Returns undefined when it is neither. */
export function countryCode(value: string | null | undefined): string | undefined {
  const v = value?.trim();
  if (!v) return undefined;
  if (/^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  return countryNames().get(fold(v));
}

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** One of these, or all of them close together, is safe to use. Otherwise the name is ambiguous. */
function settle(list: Candidate[]): Candidate | undefined {
  if (list.length < 2) return list[0];
  const sorted = [...list].sort((a, b) => b.population - a.population);
  const [top, next] = sorted;
  if (sorted.every((c) => haversineKm(top, c) <= 50)) return top;
  return top.population >= 10 * next.population ? top : undefined;
}

/**
 * Turns a city name into a point with the bundled GeoNames list. When a name could mean two places
 * it returns nothing, because a wrong point could invent a trip.
 */
export class PlaceIndex {
  private cities = new Map<string, Candidate[]>();
  private regions = new Set<string>();
  readonly size: number;

  constructor(tsv: string) {
    let country = '';
    let region = '';
    let size = 0;
    for (const line of tsv.split('\n')) {
      if (!line) continue;
      const cells = line.split('\t');
      // A line that starts with a tab repeats the country and region of the line before.
      if (cells.length === 6) [country, region] = [cells[0], fold(cells[1])];
      const [name, lat, lon, population] = cells.slice(-4);
      const key = `${country.toLowerCase()}|${fold(name)}`;
      const candidate = { region, lat: Number(lat), lon: Number(lon), population: Number(population) };
      const list = this.cities.get(key);
      if (list) list.push(candidate);
      else this.cities.set(key, [candidate]);
      if (region) this.regions.add(`${country.toLowerCase()}|${region}`);
      size++;
    }
    this.size = size;
  }

  find(place: Place): { lat: number; lon: number } | undefined {
    if (!place.city) return undefined;
    const country = place.country.toLowerCase();
    const name = fold(place.city);
    const alias = ALIASES[`${country}|${name}`];
    const all = this.cities.get(`${country}|${name}`) ?? (alias ? this.cities.get(`${country}|${alias}`) : undefined);
    if (!all) return undefined;
    const region = place.region ? fold(place.region) : '';
    if (region && this.regions.has(`${country}|${region}`)) {
      const inRegion = all.filter((c) => c.region === region);
      if (inRegion.length) return settle(inRegion);
      // The region is real and has no such city. Trust the name only if it is unique in the country.
      return all.length === 1 ? all[0] : undefined;
    }
    return settle(all);
  }
}
