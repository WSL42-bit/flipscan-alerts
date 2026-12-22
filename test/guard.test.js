// Bewaker om de scrapers: pauzeren bij een blokkade, eBay binnen de daglimiet houden, beheerder waarschuwen.
const test = require('node:test');
const assert = require('node:assert/strict');
const createGuard = require('../src/scrapers/guard');
const platforms = require('../src/platforms');

const MIN = 60 * 1000;
const FAILS = createGuard.FAILS_TO_PAUSE;
function clock(start) { let t = start || 1_800_000_000_000; const now = () => t; now.add = ms => { t += ms; }; return now; }
const fails = msg => ({ n: 0, async search() { this.n++; throw new Error(msg); } });
const skipped = async fn => { try { await fn(); } catch (e) { return e.skipped === true ? e : null; } return null; };

test('a few failures in a row pause the platform, without calling it again', async () => {
  const now = clock();
  const scraper = fails('Vinted HTTP 403');
  const g = createGuard('Vinted', scraper, { now });
  for (let i = 0; i < FAILS; i++) await assert.rejects(() => g.search({ query: 'a' }), /HTTP 403/);
  assert.equal(scraper.n, FAILS);
  const e = await skipped(() => g.search({ query: 'a' }));
  assert.ok(e && e.paused, 'het volgende verzoek wordt overgeslagen');
  assert.equal(scraper.n, FAILS, 'geen verzoek naar het platform tijdens de pauze');
  const st = g.state();
  assert.equal(st.ok, false);
  assert.equal(st.paused, true);
  assert.equal(st.error, 'Vinted HTTP 403');
});

test('after the pause one probe goes out, a failure doubles the pause up to half an hour', async () => {
  const now = clock();
  const scraper = fails('eBay HTTP 429');
  const g = createGuard('eBay', scraper, { now });
  for (let i = 0; i < FAILS; i++) await assert.rejects(() => g.search({ query: 'a' }));
  let pause = createGuard.PAUSE_MIN_MS;
  for (let round = 0; round < 7; round++) {
    now.add(pause - 1000);
    assert.ok(await skipped(() => g.search({ query: 'a' })), 'nog op pauze na ' + (pause - 1000) + ' ms');
    now.add(1001);
    const before = scraper.n;
    await assert.rejects(() => g.search({ query: 'a' }), /HTTP 429/);
    assert.equal(scraper.n, before + 1, 'precies één proefverzoek');
    pause = Math.min(30 * MIN, pause * 2);
  }
  assert.equal(pause, 30 * MIN);
});

test('only one probe at a time, and a success puts everything back to normal', async () => {
  const now = clock();
  let mode = 'fail', release;
  const scraper = { n: 0, search() { this.n++; if (mode === 'fail') return Promise.reject(new Error('Vinted HTTP 403')); return new Promise(r => { release = () => r([{ id: 1 }]); }); } };
  const g = createGuard('Vinted', scraper, { now });
  for (let i = 0; i < FAILS; i++) await assert.rejects(() => g.search({ query: 'a' }));
  now.add(createGuard.PAUSE_MIN_MS + 1);
  mode = 'slow';
  const probe = g.search({ query: 'a' });
  assert.ok(await skipped(() => g.search({ query: 'b' })), 'tweede verzoek wacht op de proef');
  release();
  assert.deepEqual(await probe, [{ id: 1 }]);
  const st = g.state();
  assert.equal(st.ok, true);
  assert.equal(st.paused, false);
  assert.equal(st.error, null);
  assert.ok(st.lastOkAt);
});

test('an error about one odd search term does not pause the platform', async () => {
  const g = createGuard('eBay', fails('eBay HTTP 400'), { now: clock() });
  for (let i = 0; i < 10; i++) await assert.rejects(() => g.search({ query: 'a' }), /HTTP 400/);
  assert.equal(g.state().ok, true);
  assert.equal(g.state().paused, false);
});

test('daily limit: calls are spread fairly over the search terms and stay under the limit', async () => {
  const now = clock();
  const perDay = 4320; // één verzoek per 20 seconden
  const count = {};
  const scraper = { async search(s) { count[s.query] = (count[s.query] || 0) + 1; return []; } };
  const g = createGuard('eBay', scraper, { now, lanes: { worker: { perDay, perKey: true } } }).lane('worker');
  const terms = ['iphone 13', 'nike dunk', 'ps5', 'airpods', 'lego'];
  // Een dag lang vraagt de worker elke 30 seconden alle vijf de termen
  for (let t = 0; t < 24 * 60 * 2; t++) {
    for (const q of terms) { try { await g.search({ query: q }); } catch (e) { assert.equal(e.skipped, true); assert.equal(e.budget, true); } }
    now.add(30 * 1000);
  }
  const total = Object.values(count).reduce((a, b) => a + b, 0);
  assert.ok(total <= perDay, total + ' verzoeken is boven de limiet van ' + perDay);
  assert.ok(total > perDay * 0.7, total + ' verzoeken: het budget wordt wel gebruikt');
  const each = Object.values(count);
  assert.ok(Math.max(...each) - Math.min(...each) <= 1, 'elke term komt even vaak aan de beurt: ' + JSON.stringify(count));
});

test('daily limit: one search term alone is still checked every 30 seconds', async () => {
  const now = clock();
  let n = 0;
  const g = createGuard('eBay', { async search() { n++; return []; } }, { now, lanes: { worker: { perDay: 4140, perKey: true } } }).lane('worker');
  for (let t = 0; t < 20; t++) { await g.search({ query: 'iphone 13', max_price: 400 }); now.add(30 * 1000); }
  assert.equal(n, 20);
});

test('daily limit: a search term nobody asks for anymore stops counting after a quarter of an hour', async () => {
  const now = clock();
  const guard = createGuard('eBay', { async search() { return []; } }, { now, lanes: { worker: { perDay: 4320, perKey: true } } });
  const g = guard.lane('worker');
  await g.search({ query: 'a' }); await g.search({ query: 'b' });
  assert.equal(guard.state().everySec, 40);
  now.add(16 * MIN);
  await g.search({ query: 'a' });
  assert.equal(guard.state().everySec, 20);
});

test('the homepage feed gets its own small share and cannot use up the limit of the alerts', async () => {
  const now = clock();
  let n = 0;
  const guard = createGuard('eBay', { async search() { n++; return []; } }, { now, lanes: { worker: { perDay: 4140, perKey: true }, feed: { perDay: 360 } } });
  const feed = guard.lane('feed');
  await feed.search({ query: 'a' });
  assert.ok((await skipped(() => feed.search({ query: 'b' }))).budget, 'tweede verzoek in dezelfde ronde wacht');
  now.add(4 * MIN);
  await feed.search({ query: 'b' });
  assert.equal(n, 2);
  await guard.lane('worker').search({ query: 'c' });
  assert.equal(n, 3, 'de meldingen hebben er geen last van');
});

test('no limit configured: nothing is ever held back', async () => {
  let n = 0;
  const g = createGuard('Marktplaats', { async search() { n++; return []; } }, { now: clock() }).lane('worker');
  for (let i = 0; i < 50; i++) await g.search({ query: 'x' });
  assert.equal(n, 50);
});

function memory() {
  const m = new Map();
  return { m, get: async k => m.get(k) || null, set: async (k, v) => { m.set(k, v); }, del: async k => { m.delete(k); } };
}
const up = { ok: true, paused: false, lastOkAt: '2026-12-22T10:00:00.000Z' };

test('admin hears it once when a platform is down for half an hour, and once when it is back', async () => {
  const sent = [], store = memory();
  const notify = async t => { sent.push(t); };
  const t0 = Date.parse('2026-12-22T12:00:00Z');
  const down = { ok: false, paused: true, error: 'Vinted HTTP 403', downSince: new Date(t0).toISOString() };
  await platforms.watch(notify, store, { marktplaats: up, vinted: down, ebay: up }, t0 + 29 * MIN);
  assert.equal(sent.length, 0, 'korte storing: geen bericht');
  await platforms.watch(notify, store, { marktplaats: up, vinted: down, ebay: up }, t0 + 31 * MIN);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Vinted ligt plat/);
  assert.match(sent[0], /Vinted HTTP 403/);
  for (let m = 32; m < 600; m += 30) await platforms.watch(notify, store, { marktplaats: up, vinted: down, ebay: up }, t0 + m * MIN);
  assert.equal(sent.length, 1, 'niet elke minuut opnieuw');
  await platforms.watch(notify, store, { marktplaats: up, vinted: down, ebay: up }, t0 + 25 * 60 * MIN + 31 * MIN);
  assert.equal(sent.length, 2, 'na een dag een herinnering');
  await platforms.watch(notify, store, { marktplaats: up, vinted: up, ebay: up }, t0 + 26 * 60 * MIN);
  assert.equal(sent.length, 3);
  assert.match(sent[2], /Vinted werkt weer/);
  await platforms.watch(notify, store, { marktplaats: up, vinted: up, ebay: up }, t0 + 27 * 60 * MIN);
  assert.equal(sent.length, 3);
});

test('after a restart the admin is not warned again, and "works again" waits for a real success', async () => {
  const sent = [], store = memory();
  const notify = async t => { sent.push(t); };
  const t0 = Date.parse('2026-12-22T12:00:00Z');
  await store.set('platform_down_ebay', String(t0));
  // Net herstart: nog geen enkel verzoek gedaan, dus we weten niet of het werkt
  const fresh = { ok: true, paused: false, calls: 0 };
  await platforms.watch(notify, store, { marktplaats: fresh, vinted: fresh, ebay: fresh }, t0 + 5 * MIN);
  assert.equal(sent.length, 0);
  const down = { ok: false, paused: true, error: 'eBay HTTP 429', downSince: new Date(t0 + 5 * MIN).toISOString() };
  await platforms.watch(notify, store, { marktplaats: up, vinted: up, ebay: down }, t0 + 40 * MIN);
  assert.equal(sent.length, 0, 'al gewaarschuwd voor de herstart');
  await platforms.watch(notify, store, { marktplaats: up, vinted: up, ebay: up }, t0 + 60 * MIN);
  assert.deepEqual(sent.map(s => /eBay werkt weer/.test(s)), [true]);
});

test('/stats shows a line only for a platform that is down or slowed by the daily limit', () => {
  assert.deepEqual(platforms.statsLines({ marktplaats: up, vinted: up, ebay: { ...up, everySec: 21 } }), []);
  const lines = platforms.statsLines({ marktplaats: up, vinted: { ok: false, paused: true, error: 'Vinted HTTP 403' }, ebay: { ...up, everySec: 630 } });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Vinted ligt plat: Vinted HTTP 403/);
  assert.match(lines[1], /eBay: elke zoekterm om de 11 min/);
});
