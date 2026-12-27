// Invented rows with a known answer. DQL's `data` command puts them in place of `fetch`, so the
// app's own queries run on a real environment without writing anything to it.
const HOUR = 3_600_000;
type Geo = { country: string; city?: string; region?: string; lat?: number; lon?: number };

export function testLogins(now: number): object[] {
  const out: object[] = [];
  const login = (user: string, hoursAgo: number, geo: Geo, { outcome = 'success', ip = `192.0.2.${(out.length % 200) + 1}` } = {}) => {
    const event = { action: 'login', username: `${user}@example.com`, outcome, application: 'Test Banking', client_ip: ip, request_id: `r${out.length}`, geo };
    out.push({ timestamp: new Date(now - hoursAgo * HOUR).toISOString(), content: JSON.stringify(event) });
  };
  const kl = { country: 'MY', city: 'Kuala Lumpur' };
  // Should open a case
  for (let i = 0; i < 4; i++) login('test.alice', 5.1 + i / 60, { country: 'BR', city: 'São Paulo', lat: -23.55, lon: -46.63 }, { outcome: 'failure', ip: '198.51.100.24' });
  login('test.alice', 5.7, { country: 'SG', city: 'Singapore', lat: 1.35, lon: 103.82 });
  login('test.alice', 5, { country: 'BR', city: 'São Paulo', lat: -23.55, lon: -46.63 }, { ip: '198.51.100.24' });
  login('test.bob', 9, { country: 'Malaysia', city: 'Kuala Lumpur' });
  login('test.bob', 7, { country: 'GB', city: 'London', region: 'England' });
  login('test.gina', 13, { country: 'DE', city: 'Frankfurt', region: 'Hesse' });
  login('test.gina', 10, { country: 'US', city: 'New York', region: 'New York' });
  // Should not: close together, slow enough, failed only, and a city name that fits several places
  login('test.carol', 4, kl);
  login('test.carol', 3, { country: 'SG', city: 'Singapore' });
  login('test.dave', 20, { country: 'JP', city: 'Tokyo', region: 'Tokyo' });
  login('test.dave', 6, { country: 'AU', city: 'Sydney', region: 'New South Wales' });
  login('test.eve', 4, { country: 'MY', city: 'Petaling Jaya', region: 'Selangor' });
  for (let i = 0; i < 6; i++) login('test.eve', 3.5 + i / 60, { country: 'PL', city: 'Warsaw' }, { outcome: 'failure', ip: '198.51.100.80' });
  login('test.frank', 4, kl);
  login('test.frank', 3, { country: 'US', city: 'Springfield' });
  // Ordinary users, so that the application has enough of them to be scored
  const homes: Geo[] = [kl, { country: 'SG', city: 'Singapore' }, { country: 'ID', city: 'Jakarta' }, { country: 'TH', city: 'Bangkok' }, { country: 'IN', city: 'Bangalore', region: 'Karnataka' }, { country: 'AU', city: 'Melbourne', region: 'Victoria' }, { country: 'JP', city: 'Osaka', region: 'Osaka' }, { country: 'PH', city: 'Manila' }, { country: 'VN', city: 'Hanoi' }, { country: 'MY' }];
  for (let i = 0; i < 130; i++) login(`test.user${i}`, 2 + (i % 20), homes[i % homes.length]);
  for (let i = 0; i < 30; i++) login(`test.user${i % 15}`, 1.5 + i / 120, { country: 'NL', city: 'Amsterdam' }, { outcome: 'failure', ip: '198.51.100.77' });
  return out;
}

export function testRum(now: number): { events: object[]; sessions: object[] } {
  const events: object[] = [];
  const sessions: object[] = [];
  const visit = (session: string, instance: string, user: string | null, hoursAgo: number, geo: Geo, over: object = {}, open = false) => {
    for (const minutes of [0, 4])
      events.push({
        start_time: new Date(now - hoursAgo * HOUR + minutes * 60_000).toISOString(), end_time: new Date(now - hoursAgo * HOUR + minutes * 60_000 + 900).toISOString(),
        'dt.rum.user_type': 'real_user', 'dt.rum.session.id': session, 'dt.rum.instance.id': instance, 'frontend.name': 'Test Web',
        'browser.name': 'Chrome', 'os.name': 'Windows', 'client.isp': 'Test ISP',
        'geo.country.iso_code': geo.country, 'geo.city.name': geo.city, 'geo.region.name': geo.region,
        'geo.location.latitude': geo.lat ?? null, 'geo.location.longitude': geo.lon ?? null, 'device.is_rooted': false, 'browser.is_webdriver': false,
        'characteristics.classifier': 'page_summary', 'page.url.full': 'https://shop.example.com/app', 'page.url.path': '/app', 'page.url.query': null, 'page.source.url.path': null, 'performance.type': 'navigate',
        'characteristics.has_user_identifier': open, 'user.identifier': open ? user : null, ...over,
      });
    // Dynatrace writes the session record only after the session has ended
    if (!open && !sessions.some((s) => (s as Record<string, unknown>)['dt.rum.session.id'] === session)) sessions.push({ start_time: new Date(now - hoursAgo * HOUR).toISOString(), 'dt.rum.session.id': session, 'user.identifier': user });
  };
  // One session in two places, and the browser changed: a copied session
  visit('s1', 'd1', 'rum.one', 6, { country: 'TH', city: 'Bangkok' });
  visit('s1', 'd1', 'rum.one', 5.7, { country: 'PL', city: 'Warsaw' }, { 'browser.name': 'Firefox' });
  // One device in two places without a user
  visit('s2', 'd2', null, 4, { country: 'AE', city: 'Dubai' });
  visit('s3', 'd2', null, 3.5, { country: 'TR', city: 'Istanbul' });
  // An ordinary user, a mobile user with GPS, and a synthetic test that must be left out
  visit('s4', 'd4', 'rum.two', 3, { country: 'MY', city: 'Kuala Lumpur' });
  visit('s5', 'd5', 'rum.three', 3, { country: 'SG', city: 'Singapore', lat: 1.3, lon: 103.8 }, { 'browser.name': null, 'os.name': 'iOS' });
  visit('s6', 'd4', 'rum.two', 2.9, { country: 'US', city: 'Ashburn', region: 'Virginia' }, { 'dt.rum.user_type': 'synthetic' });
  // One user on two devices, in sessions that are still open
  visit('s7', 'd7', 'rum.four', 0.3, { country: 'JP', city: 'Osaka' }, {}, true);
  visit('s8', 'd8', 'rum.four', 0.15, { country: 'PT', city: 'Lisbon' }, { 'browser.name': 'Safari' }, true);
  // Six failed logins by one user who gets in afterwards, five on a device where nobody does, and a plain visit to the login page
  const load = (session: string, instance: string, page: string, minutesAgo: number, over: object = {}) => events.push({
    ...events[0], start_time: new Date(now - minutesAgo * 60_000).toISOString(), end_time: new Date(now - minutesAgo * 60_000 + 300).toISOString(),
    'dt.rum.session.id': session, 'dt.rum.instance.id': instance, 'geo.city.name': session === 's7' ? 'Osaka' : 'Madrid', 'geo.country.iso_code': session === 's7' ? 'JP' : 'ES',
    'characteristics.classifier': 'navigation', 'page.url.full': `https://shop.example.com/app/${page}`, 'page.url.path': `/app/${page.split('?')[0]}`, 'page.url.query': page.split('?')[1] ?? null, ...over,
  });
  for (let n = 0; n < 6; n++) load('s7', 'd7', 'login?failed', 16 - n / 10);
  for (let n = 0; n < 5; n++) load('s9', 'd9', 'login?error', 30 - n / 10);
  load('s9', 'd9', 'login', 31);
  load('s9', 'd9', 'login', 30.8, { 'page.source.url.path': '/app/login', 'performance.type': 'reload' });
  // An application whose login page has an unusual name and no error in its address
  const own = { 'frontend.name': 'Test Portal', 'page.source.url.path': '/app/entrance' };
  for (let n = 0; n < 5; n++) load('s10', 'd10', 'entrance', 40 - n / 10, own);
  return { events, sessions };
}

/** `times` turns JSON strings back into the timestamps that a real table has. */
export const inline = (rows: object[], ...times: string[]): string =>
  `data json:"""${JSON.stringify(rows)}"""\n| fieldsAdd ${times.map((t) => `${t} = toTimestamp(${t})`).join(', ')}`;
