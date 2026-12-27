import { writeFileSync } from 'node:fs';
import { DOC_QUERIES } from '../ui/app/data/queries.ts';

for (const [name, query] of Object.entries(DOC_QUERIES)) writeFileSync(`docs/queries/${name}.dql`, `${query}\n`);
