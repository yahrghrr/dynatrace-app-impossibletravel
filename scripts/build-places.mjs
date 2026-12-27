// Builds ui/assets/places.tsv, the city list bundled with the app, from GeoNames (CC BY 4.0).
// Run with `npm run build:places`. Only needed when the list should be refreshed.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const cities = require('all-the-cities');
const regions = new Map(require('cities.json/admin1.json').map((r) => [r.code, r.name]));
const MIN_POPULATION = 1000;

const rows = cities
  .filter((c) => c.population >= MIN_POPULATION && !/[\t\n]/.test(c.name))
  .map((c) => ({
    country: c.country,
    region: regions.get(`${c.country}.${c.adminCode}`) ?? '',
    name: c.name,
    lat: c.loc.coordinates[1].toFixed(2),
    lon: c.loc.coordinates[0].toFixed(2),
    population: c.population,
  }))
  .sort((a, b) => a.country.localeCompare(b.country) || a.region.localeCompare(b.region) || b.population - a.population);

// Country and region repeat on many lines, so a line that starts with a tab reuses the previous ones.
let previous = '';
const lines = rows.map((r) => {
  const head = `${r.country}\t${r.region}`;
  const line = `${head === previous ? '' : head}\t${r.name}\t${r.lat}\t${r.lon}\t${r.population}`;
  previous = head;
  return line;
});
writeFileSync(new URL('../ui/assets/places.tsv', import.meta.url), lines.join('\n') + '\n');
console.log(`${rows.length} places, ${new Set(rows.map((r) => r.country)).size} countries`);
