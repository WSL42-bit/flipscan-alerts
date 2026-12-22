// Rooktest van de hele app over HTTP, zonder database, Stripe of Telegram (alles nep via createApp).
// Bewijst dat de app start zonder achtergrondtaken en dat pagina's, API, bot en beveiligingsheaders werken.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
process.env.SESSION_SECRET = 'local-test-secret-never-used-in-production';
delete process.env.SITE_URL;
delete process.env.BASE_URL;
const createApp = require('../src/app');
const auth = require('../src/auth');
const render = require('../src/render');
const tgReal = require('../src/telegram');

const TOKEN = '123456:test-token';
const user = { chat_id: '555', username: 'tester', first_name: 'Test', tier: 'pro', plan_interval: 'month', paused: false, stripe_customer_id: null };

function setup(overrides = {}) {
  const calls = { sql: [], sent: [], started: [] };
  const pool = {
    async query(sql, params) {
      calls.sql.push({ sql, params });
      if (overrides.failSql && overrides.failSql.test(sql)) throw new Error('database weg');
      if (sql.startsWith('SELECT chat_id, username')) return { rows: [user] };
      if (sql.startsWith('INSERT INTO alert_users')) return { rows: [{ is_new: overrides.isNew !== false }] };
      return { rows: [], rowCount: 0 };
    },
    async connect() { throw new Error('geen transacties in deze test'); }
  };
  const telegram = {
    webhookSecret: tgReal.webhookSecret, esc: tgReal.esc,
    async sendMessage(chatId, text, extra) { calls.sent.push({ chatId, text, extra }); return { ok: true }; }
  };
  const growth = {
    FOUNDER_TOTAL: 100,
    async founderLeft() { return 0; },
    async onStart(chatId, payload, isNew) { calls.started.push({ chatId, payload, isNew }); },
    async isAdminChat() { return false; }, async claimAdmin() { return false; }
  };
  const livefeed = { get: () => ({ updatedAt: '2026-12-22T10:00:00.000Z', checked: 90, stats: { 'playstation 5': { median: 400 } },
    items: [{ id: 'vinted:1', title: 'PlayStation 5', price: 320, query: 'playstation 5', platform: 'vinted' }, { id: 'vinted:2', title: 'Nike Dunk', price: 80, query: 'nike dunk', platform: 'vinted' }] }) };
  const env = { TELEGRAM_BOT_TOKEN: TOKEN, ...overrides.env };
  const platforms = { status: () => ({ marktplaats: { ok: true, paused: false }, vinted: { ok: false, paused: true, error: 'Vinted HTTP 403' }, ebay: { ok: true, paused: false, everySec: 63 } }) };
  const app = createApp({ pool, telegram, growth, livefeed, platforms, video: {}, stripe: overrides.stripe || null, env });
  return { app, calls };
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { return await fn((p, opts) => fetch(base + p, { redirect: 'manual', ...opts })); } finally { await new Promise(r => server.close(r)); }
}
const cookie = 'fsa=' + auth.sessionToken('555');
const json = (body, headers) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const wait = ms => new Promise(r => setTimeout(r, ms));

test('health, security headers on every kind of response, no framework banner', async () => {
  await withServer(setup().app, async get => {
    const health = await get('/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    for (const p of ['/health', '/', '/bestaat-niet', '/api/me', '/assets/site.css', '/robots.txt']) {
      const res = await get(p);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', p);
      assert.equal(res.headers.get('x-frame-options'), 'DENY', p);
      const csp = res.headers.get('content-security-policy');
      for (const part of ["default-src 'self'", "script-src 'self' https://static.cloudflareinsights.com;", "connect-src 'self' https://cloudflareinsights.com;", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "img-src 'self' https: data:"]) assert.ok(csp.includes(part), p + ' mist ' + part);
      assert.equal(res.headers.get('x-powered-by'), null, p);
    }
  });
});

test('every public page and the dashboard render, unknown addresses give a real 404', async () => {
  await withServer(setup().app, async get => {
    for (const page of render.PAGES.filter(p => p.url !== '/404').map(p => p.url).concat(['/dashboard'])) {
      const res = await get(page);
      assert.equal(res.status, 200, page);
      assert.match(res.headers.get('content-type'), /text\/html/, page);
      const html = await res.text();
      assert.ok(html.toLowerCase().startsWith('<!doctype html>') && html.includes('</html>'), page);
      assert.ok(!html.includes('{{'), page + ' heeft een niet ingevulde {{plek}}');
    }
    const missing = await get('/bestaat-niet');
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /text\/html/);
    assert.ok((await missing.text()).includes('</html>'));
    assert.equal((await get('/404')).status, 404);
    const api = await get('/api/bestaat-niet');
    assert.equal(api.status, 404);
    assert.deepEqual(await api.json(), { error: 'Niet gevonden' });
  });
});

test('robots and sitemap point to the public domain', async () => {
  await withServer(setup().app, async get => {
    const robots = await (await get('/robots.txt')).text();
    assert.ok(robots.includes('Sitemap: https://flipscanalerts.nl/sitemap.xml'));
    assert.ok(robots.includes('Disallow: /api/'));
    const sitemap = await get('/sitemap.xml');
    assert.match(sitemap.headers.get('content-type'), /xml/);
    const xml = await sitemap.text();
    assert.ok(xml.includes('<loc>https://flipscanalerts.nl/</loc>') && !xml.includes('railway.app') && !xml.includes('/dashboard'));
  });
});

test('assets: a year for fonts and the right ?v=, five minutes otherwise', async () => {
  await withServer(setup().app, async get => {
    const file = path.join(render.PUB, 'assets', 'site.css');
    const v = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
    const long = 'public, max-age=31536000, immutable';
    assert.equal((await get('/assets/site.css?v=' + v)).headers.get('cache-control'), long);
    assert.equal((await get('/assets/site.css')).headers.get('cache-control'), 'public, max-age=300');
    assert.equal((await get('/assets/site.css?v=verkeerd')).headers.get('cache-control'), 'public, max-age=300');
    const fonts = path.join(render.PUB, 'assets', 'fonts');
    const font = fs.existsSync(fonts) ? fs.readdirSync(fonts).find(f => f.endsWith('.woff2')) : null;
    if (font) assert.equal((await get('/assets/fonts/' + font)).headers.get('cache-control'), long);
    // De pagina verwijst naar precies die versie
    assert.ok((await (await get('/')).text()).includes('/assets/site.css?v=' + v));
    assert.equal((await get('/assets/../../package.json')).status, 404);
  });
});

test('api requires a valid session; /api/me returns user, plans and limits', async () => {
  await withServer(setup().app, async get => {
    for (const headers of [{}, { cookie: 'fsa=kapot' }, { cookie: 'fsa=%E0%A4%A' }, { cookie: 'fsa=' + auth.sign({ c: '555', exp: Date.now() + 60000, k: 'login' }) }]) {
      const res = await get('/api/me', { headers });
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: 'Niet ingelogd' });
    }
    for (const [method, p] of [['GET', '/api/searches'], ['POST', '/api/searches'], ['PATCH', '/api/searches/1'], ['DELETE', '/api/searches/1'], ['POST', '/api/pause'], ['POST', '/api/checkout'], ['POST', '/api/portal']]) {
      assert.equal((await get(p, { method })).status, 401, method + ' ' + p);
    }
    const me = await (await get('/api/me', { headers: { cookie } })).json();
    assert.deepEqual(me.user, user);
    assert.deepEqual(me.limits, { searches: 25, terms: 15, exclude: 20 });
    assert.equal(me.tier.maxSearches, 25);
    assert.equal(me.plans.week.price, '€4,99');
    assert.equal(me.plans.month.price, '€14,99');
    assert.equal(me.trialDays, 2);
    assert.equal(me.trialAvailable, true);
    assert.equal(me.hasBilling, false);
  });
});

test('live feed and founder are public, cached for a minute and keep their shape', async () => {
  await withServer(setup().app, async get => {
    const feed = await get('/api/live-feed');
    assert.equal(feed.headers.get('cache-control'), 'public, max-age=60');
    const data = await feed.json();
    assert.deepEqual(Object.keys(data), ['updatedAt', 'checked', 'items']);
    assert.equal(data.items[0].median, 400);
    assert.equal('median' in data.items[1], false);
    const founder = await get('/api/founder');
    assert.equal(founder.headers.get('cache-control'), 'public, max-age=60');
    assert.deepEqual(await founder.json(), { left: 0, total: 100 });
    const status = await get('/api/status');
    assert.equal(status.status, 200);
    assert.equal(status.headers.get('cache-control'), 'no-store');
    const st = await status.json();
    assert.deepEqual(Object.keys(st), ['platforms']);
    assert.equal(st.platforms.vinted.error, 'Vinted HTTP 403');
    assert.equal(st.platforms.ebay.everySec, 63);
  });
});

test('login link becomes a session cookie once valid, never otherwise', async () => {
  await withServer(setup().app, async get => {
    const link = new URL(auth.loginLink('555'));
    assert.equal(link.origin, 'https://flipscanalerts.nl');
    const ok = await get(link.pathname + link.search);
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.get('location'), '/dashboard');
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const set = ok.headers.get('set-cookie');
    assert.match(set, /^fsa=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/);
    assert.equal((await get('/api/me', { headers: { cookie: set.split(';')[0] } })).status, 200);
    // Een sessietoken is geen login link, en een verlopen of verzonnen link ook niet
    for (const t of ['', 'x.y', auth.sessionToken('555'), auth.sign({ c: '555', exp: Date.now() - 1000, k: 'login' })]) {
      const res = await get('/login?t=' + encodeURIComponent(t));
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('set-cookie'), null);
    }
    const out = await get('/logout', { method: 'POST' });
    assert.match(out.headers.get('set-cookie'), /^fsa=; .*Max-Age=0$/);
  });
});

test('broken input and failing database give a clean error and the server keeps running', async () => {
  const { app } = setup({ failSql: /FROM alert_searches/ });
  await withServer(app, async get => {
    const bad = await get('/api/pause', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: '{kapot' });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'Ongeldig verzoek' });
    const big = await get('/api/pause', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ x: 'a'.repeat(200000) }) });
    assert.equal(big.status, 413);
    const fail = await get('/api/searches', { headers: { cookie } });
    assert.equal(fail.status, 500);
    assert.deepEqual(await fail.json(), { error: 'Er ging iets mis' });
    assert.equal((await get('/health')).status, 200);
    // Geen Stripe ingesteld: betalen en de webhook zeggen dat eerlijk
    assert.equal((await get('/api/checkout', json({ interval: 'month' }, { cookie }))).status, 503);
    assert.equal((await get('/api/portal', json({}, { cookie }))).status, 503);
    assert.equal((await get('/stripe/webhook', json({ id: 'evt_1' }))).status, 503);
  });
});

test('bot: only Telegram (secret token) is heard; /start records the source for new users', async () => {
  const secret = tgReal.webhookSecret(TOKEN);
  const update = text => ({ message: { text, chat: { id: 555, type: 'private' }, from: { id: 555, username: 'tester', first_name: 'Test' } } });
  const { app, calls } = setup();
  await withServer(app, async get => {
    for (const headers of [{}, { 'x-telegram-bot-api-secret-token': 'fout' }]) {
      assert.equal((await get('/tg/webhook', json(update('/start src_tiktok'), headers))).status, 200);
    }
    await wait(30);
    assert.equal(calls.sent.length, 0);
    assert.equal(calls.sql.length, 0);

    const headers = { 'x-telegram-bot-api-secret-token': secret };
    await get('/tg/webhook', json(update('/start src_tiktok'), headers));
    await wait(30);
    assert.deepEqual(calls.started, [{ chatId: 555, payload: 'src_tiktok', isNew: true }]);
    assert.equal(calls.sent.length, 1);
    assert.ok(calls.sent[0].text.includes('Welkom bij <b>FlipScan Alerts</b>') && calls.sent[0].text.includes('binnen een minuut') && calls.sent[0].text.includes('€4,99 per week of €14,99 per maand'));
    const url = new URL(calls.sent[0].extra.reply_markup.inline_keyboard[0][0].url);
    assert.equal(url.origin + url.pathname, 'https://flipscanalerts.nl/login');
    assert.equal(auth.verify(url.searchParams.get('t')).c, '555');

    // /login is geen /start: geen bron, wel een link. Groepen en berichten zonder tekst worden genegeerd.
    await get('/tg/webhook', json(update('/login'), headers));
    await get('/tg/webhook', json({ message: { text: '/start', chat: { id: -1, type: 'group' }, from: { id: 1 } } }, headers));
    await get('/tg/webhook', json({ message: { chat: { id: 555, type: 'private' }, from: { id: 555 } } }, headers));
    await get('/tg/webhook', json({}, headers));
    await wait(30);
    assert.equal(calls.started.length, 1);
    assert.equal(calls.sent.length, 2);
    assert.ok(!calls.sent[1].text.includes('Welkom'));

    await get('/tg/webhook', json(update('/pauze'), headers));
    await get('/tg/webhook', json(update('/stats'), headers));
    await get('/tg/webhook', json(update('hallo'), headers));
    await wait(30);
    assert.ok(calls.sql.some(c => c.sql.startsWith('UPDATE alert_users SET paused=TRUE')));
    assert.ok(calls.sent[2].text.includes('pauze'));
    assert.equal(calls.sent[3].text, 'Dit commando is alleen voor de beheerder.');
    assert.ok(calls.sent[4].text.startsWith('Commando'));
  });
});

test('bot webhook is closed when no bot token is configured', async () => {
  const { app, calls } = setup({ env: { TELEGRAM_BOT_TOKEN: '' } });
  await withServer(app, async get => {
    // Het geheim dat je zou krijgen als het token ontbreekt mag niet werken
    const guess = crypto.createHash('sha256').update('undefined').digest('hex').slice(0, 32);
    await get('/tg/webhook', json({ message: { text: '/start', chat: { id: 1, type: 'private' }, from: { id: 1 } } }, { 'x-telegram-bot-api-secret-token': guess }));
    await wait(30);
    assert.equal(calls.sql.length, 0);
    assert.equal(calls.sent.length, 0);
  });
});
