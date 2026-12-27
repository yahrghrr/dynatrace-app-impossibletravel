// Renders the README images into docs/images. Needs Playwright, and ffmpeg for the animated globe.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feature } from 'topojson-client';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(root, '../../images');
const topo = JSON.parse(await readFile(join(root, 'node_modules/world-atlas/land-110m.json')));
const land = JSON.stringify(feature(topo, topo.objects.land));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/land') return res.end(land);
  const query = pathname.match(/^\/queries\/([\w-]+\.dql)$/);
  if (query) return res.end(await readFile(resolve(root, '../../queries', query[1])));
  const file = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root.replace(/[\\/]$/, '') + sep)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const open = async (view, viewport, deviceScaleFactor) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor });
  page.on('pageerror', (e) => { throw e; });
  page.on('console', (m) => m.type() === 'error' && console.error(m.text(), m.location().url));
  await page.goto(`${base}?view=${view}`);
  await page.waitForSelector('body[data-ready]', { timeout: 8000 });
  return page;
};

for (const view of ['overview', 'case', 'unidentified', 'signals', 'recommendations', 'setup', 'dql', 'technical']) {
  const page = await open(view, { width: 1440, height: view === 'dql' ? 800 : 900 }, 2);
  await page.screenshot({ path: join(out, `${view}.png`) });
  await page.close();
}

const frames = 60;
const dir = await mkdtemp(join(tmpdir(), 'globe-'));
const page = await open('spin', { width: 480, height: 480 }, 1);
for (let i = 0; i < frames; i++) {
  const url = await page.evaluate((k) => {
    window.frame(k);
    const src = document.getElementById('g'), c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const x = c.getContext('2d'); x.fillStyle = '#0b0b12'; x.fillRect(0, 0, c.width, c.height); x.drawImage(src, 0, 0);
    return c.toDataURL('image/jpeg', 0.95);
  }, i / frames);
  await writeFile(join(dir, `${String(i).padStart(3, '0')}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
}
await browser.close();
server.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '12', '-i', join(dir, '%03d.jpg'), '-vf',
  'split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none', join(out, 'globe.gif')]);
