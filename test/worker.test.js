// De worker tegen een echte PostgreSQL: wat gebeurt er als het misgaat of als iemand pauzeert.
// Aanvulling op database.test.js (de basis: baseline, wachtrij van 8, 429). Draait alleen met TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { url, scopedDatabase } = require('./helpers/pg');

test('worker reliability with PostgreSQL', { skip: !url }, async t => {
  const scope = await scopedDatabase('worker');
  const db = scope.db;
  const { mutate } = require('../src/searches');
  const { createWorker } = require('../src/worker');
  const matching = require('../src/matching');
  const q = (sql, params) => db.pool.query(sql, params).then(r => r.rows);
  const count = async (where, params) => (await q('SELECT COUNT(*)::int n FROM alert_seen WHERE ' + where, params))[0].n;
  const listing = (n, extra) => ({ id: String(n), platform: 'vinted', title: 'Gameboy Color paars', price: 40, url: 'https://example.com/' + n, ...extra });

  // Elke subtest krijgt een eigen gebruiker, zoekopdracht en nep-wereld
  let nextUser = 1000;
  async function world(body = {}, tier = 'pro') {
    const chat = String(++nextUser);
    await q('INSERT INTO alert_users(chat_id, tier) VALUES ($1, $2)', [chat, 'pro']);
    const created = await mutate(db.pool, chat, null, { query: 'Gameboy', platforms: ['vinted'], ...body }, 'create');
    assert.equal(created.status, 200);
    if (tier !== 'pro') await q('UPDATE alert_users SET tier=$2 WHERE chat_id=$1', [chat, tier]);
    const w = { chat, id: created.data.id, items: { vinted: [], marktplaats: [], ebay: [] }, fail: {}, response: { ok: true }, sent: [], messages: [], calls: [] };
    const source = p => ({ search: async s => { w.calls.push(p + ':' + s.query); if (w.fail[p]) throw new Error(p + ' HTTP 503'); return w.items[p].map(it => ({ ...it, platform: p })); } });
    w.sources = { vinted: source('vinted'), marktplaats: source('marktplaats'), ebay: source('ebay') };
    w.telegram = {
      async sendListing(chatId, item, label) { if (w.response.ok) w.sent.push(item.id); w.lastLabel = label; return w.response; },
      async sendMessage(chatId, text) { w.messages.push(text); return { ok: true }; }
    };
    w.worker = createWorker(db.pool, w.telegram, w.sources);
    w.check = () => w.worker.checkSearch({ id: w.id });
    w.pending = () => count('search_id=$1 AND pending', [w.id]);
    w.state = async () => (await q('SELECT platform FROM alert_platform_state WHERE search_id=$1 ORDER BY 1', [w.id])).map(r => r.platform);
    return w;
  }

  try {
    await t.test('a failed scrape is never a baseline; confirmation comes exactly once, after the first real check', async () => {
      const w = await world({ name: 'Mijn <Gameboy>' });
      w.fail.vinted = true;
      await w.check();
      assert.deepEqual(await w.state(), []);
      assert.equal(w.messages.length, 0);
      assert.equal((await q('SELECT seeded FROM alert_searches WHERE id=$1', [w.id]))[0].seeded, false);
      // Nu lukt het: wat er al staat wordt stil opgeslagen, de gebruiker krijgt één bevestiging
      w.fail.vinted = false;
      w.items.vinted = [listing(1), listing(2), listing(3)];
      await w.check();
      assert.deepEqual(await w.state(), ['vinted']);
      assert.equal(w.sent.length, 0);
      assert.deepEqual(w.messages, ['✅ Zoekopdracht <b>Mijn &lt;Gameboy&gt;</b> staat aan. Je krijgt vanaf nu alleen nieuwe advertenties.']);
      w.items.vinted.unshift(listing(4));
      await w.check();
      await w.check();
      assert.deepEqual(w.sent, ['4']);
      assert.equal(w.lastLabel, 'Mijn <Gameboy>');
      assert.equal(w.messages.length, 1);
      // Een latere storing verandert niets: geen meldingen, geen nieuwe baseline, geen verlies
      w.fail.vinted = true;
      await w.check();
      w.fail.vinted = false;
      w.items.vinted.unshift(listing(5));
      await w.check();
      assert.deepEqual(w.sent, ['4', '5']);
    });

    await t.test('a skipped platform (paused, or eBay not due yet) is no error and no baseline; the other platforms carry on', async () => {
      const w = await world({ platforms: ['vinted', 'ebay'] });
      const skip = Object.assign(new Error('eBay: nog niet aan de beurt'), { skipped: true, budget: true });
      w.sources.ebay = { search: async () => { throw skip; } };
      w.worker = createWorker(db.pool, w.telegram, w.sources);
      w.items.vinted = [listing(1)];
      const logged = [];
      const err = console.error;
      console.error = m => logged.push(String(m));
      try {
        await w.check();
        assert.deepEqual(await w.state(), ['vinted'], 'eBay krijgt geen baseline zolang hij niet echt is opgehaald');
        w.items.vinted.unshift(listing(2));
        await w.check();
        assert.deepEqual(w.sent, ['2'], 'Vinted meldt gewoon door');
        assert.deepEqual(w.worker.metrics().scrapeErrors, {}, 'overslaan telt niet als mislukt verzoek');
        assert.deepEqual(logged, [], 'en vult de log niet');
      } finally {
        console.error = err;
      }
      // Komt eBay aan de beurt, dan begint hij stil: wat er al staat is geen nieuws
      w.sources.ebay = { search: async () => [{ ...listing(50), platform: 'ebay' }] };
      w.worker = createWorker(db.pool, w.telegram, w.sources);
      await w.check();
      assert.deepEqual(await w.state(), ['ebay', 'vinted']);
      assert.deepEqual(w.sent, ['2']);
    });

    await t.test('each platform has its own baseline: a platform that comes back later starts silently', async () => {
      const w = await world({ platforms: ['vinted', 'marktplaats'] });
      w.fail.marktplaats = true;
      w.items.marktplaats = [listing('m1'), listing('m2')];
      await w.check();
      assert.deepEqual(await w.state(), ['vinted']);
      assert.equal(w.messages.length, 1); // staat aan zodra één platform werkt
      w.items.vinted = [listing(1)];
      await w.check();
      assert.deepEqual(w.sent, ['1']);
      // Marktplaats doet het weer: de twee advertenties die er al stonden zijn geen nieuws
      w.fail.marktplaats = false;
      await w.check();
      assert.deepEqual(await w.state(), ['marktplaats', 'vinted']);
      assert.deepEqual(w.sent, ['1']);
      w.items.marktplaats.unshift(listing('m3'));
      await w.check();
      assert.deepEqual(w.sent, ['1', 'm3']);
      assert.equal(w.messages.length, 1);
    });

    await t.test('several terms: each is searched, results are merged, a partly failed first check is no baseline', async () => {
      const w = await world({ terms: ['Gameboy Color', 'Gameboy Advance'], exclude: ['pocket'] });
      const byTerm = { 'Gameboy Color': [listing(1)], 'Gameboy Advance': [listing(2, { title: 'Gameboy Advance SP' }), listing(1)] };
      let failAdvance = true;
      w.sources.vinted.search = async s => { w.calls.push(s.query); if (failAdvance && s.query === 'Gameboy Advance') throw new Error('HTTP 503'); return byTerm[s.query]; };
      await w.check();
      assert.deepEqual(await w.state(), []); // één term mislukt: nog geen baseline, anders is alles van die term straks 'nieuw'
      failAdvance = false;
      await w.check();
      assert.deepEqual(w.calls.slice(-2), ['Gameboy Color', 'Gameboy Advance']);
      assert.equal(await count('search_id=$1', [w.id]), 2); // dezelfde advertentie via twee termen telt één keer
      assert.equal(w.messages[0], '✅ Zoekopdracht <b>Gameboy Color</b> staat aan (2 zoektermen). Je krijgt vanaf nu alleen nieuwe advertenties.');
      byTerm['Gameboy Advance'] = [listing(3, { title: 'Gameboy Advance rood' }), listing(4, { title: 'Gameboy Advance Pocket' }), listing(5, { title: 'Gameboy Advance hoesje' })];
      await w.check();
      assert.deepEqual(w.sent, ['3']); // uitsluitwoord en rommelfilter gelden per term
    });

    await t.test('paused or unsubscribed users get nothing; the queue expires after an hour instead of arriving late', async () => {
      const w = await world();
      await w.check();
      w.response = { ok: false, error_code: 500 };
      w.items.vinted = [listing(1), listing(2)];
      await w.check();
      assert.equal(await w.pending(), 2);
      w.response = { ok: true };
      await q("UPDATE alert_seen SET retry_at=NOW() WHERE search_id=$1", [w.id]);
      // Gepauzeerd: niets afleveren en ook niet checken
      await q('UPDATE alert_users SET paused=TRUE WHERE chat_id=$1', [w.chat]);
      assert.equal(await w.worker.deliver(w.id), 0);
      w.items.vinted.unshift(listing(3));
      const calls = w.calls.length;
      await w.check();
      assert.equal(w.calls.length, calls);
      assert.equal(await w.pending(), 2);
      // Geen abonnement meer: idem
      await q("UPDATE alert_users SET paused=FALSE, tier='free' WHERE chat_id=$1", [w.chat]);
      assert.equal(await w.worker.deliver(w.id), 0);
      await w.check();
      assert.equal(w.calls.length, calls);
      // Zoekopdracht zelf uitgezet: idem
      await q("UPDATE alert_users SET tier='pro' WHERE chat_id=$1", [w.chat]);
      await q('UPDATE alert_searches SET active=FALSE WHERE id=$1', [w.id]);
      assert.equal(await w.worker.deliver(w.id), 0);
      assert.equal(w.sent.length, 0);
      assert.equal(await w.pending(), 2);
      // Weer aan binnen het uur: de wachtrij komt alsnog
      await q('UPDATE alert_searches SET active=TRUE WHERE id=$1', [w.id]);
      await q("UPDATE alert_seen SET created_at=NOW() - INTERVAL '61 minutes' WHERE search_id=$1 AND item_id='1'", [w.id]);
      assert.equal(await w.worker.deliver(w.id), 1);
      assert.deepEqual(w.sent, ['2']);              // nummer 1 was ouder dan een uur en is vervallen
      assert.equal(await w.pending(), 0);
      assert.equal(await count("search_id=$1 AND item_id='1'", [w.id]), 1); // wel onthouden, dus nooit opnieuw 'nieuw'
    });

    await t.test('Telegram 403 (bot blocked) and 400 stop retrying; temporary errors back off and give up after six tries', async () => {
      const w = await world();
      await w.check();
      w.response = { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' };
      w.items.vinted = [listing(1), listing(2), listing(3)];
      await w.check();
      assert.equal(await w.pending(), 0);
      assert.equal(await w.worker.deliver(w.id), 0);
      // 400: alleen die ene melding vervalt, de rest gaat door
      let n = 0;
      w.telegram.sendListing = async (chat, item) => { n++; if (item.id === '5') return { ok: false, error_code: 400 }; w.sent.push(item.id); return { ok: true }; };
      w.items.vinted = [listing(4), listing(5), listing(6)];
      await w.check();
      assert.deepEqual(w.sent.sort(), ['4', '6']);
      assert.equal(await w.pending(), 0);
      // Storing zonder wachttijd van Telegram: steeds langer wachten, na zes pogingen opgeven
      w.telegram.sendListing = async () => { n++; throw new Error('timeout'); };
      w.items.vinted = [listing(7)];
      await w.check();
      let row = (await q("SELECT attempts, pending, EXTRACT(EPOCH FROM retry_at-NOW()) AS wait FROM alert_seen WHERE search_id=$1 AND item_id='7'", [w.id]))[0];
      assert.deepEqual([row.attempts, row.pending], [1, true]);
      assert.ok(Number(row.wait) > 25 && Number(row.wait) < 35);
      await q("UPDATE alert_seen SET retry_at=NOW() WHERE search_id=$1", [w.id]);
      await w.worker.deliver(w.id);
      row = (await q("SELECT attempts, EXTRACT(EPOCH FROM retry_at-NOW()) AS wait FROM alert_seen WHERE search_id=$1 AND item_id='7'", [w.id]))[0];
      assert.equal(row.attempts, 2);
      assert.ok(Number(row.wait) > 55 && Number(row.wait) < 65);
      await q("UPDATE alert_seen SET attempts=6, retry_at=NOW() WHERE search_id=$1 AND item_id='7'", [w.id]);
      const before = n;
      await w.worker.deliver(w.id);
      assert.equal(n, before);
      assert.equal(await w.pending(), 0);
    });

    await t.test('one failure does not burn the rest of the batch: the others keep their attempts and wait just as long', async () => {
      const w = await world();
      await w.check();
      w.response = { ok: false, error_code: 429, parameters: { retry_after: 40 } };
      w.items.vinted = [listing(1), listing(2), listing(3)];
      await w.check();
      const rows = await q("SELECT attempts, EXTRACT(EPOCH FROM retry_at-NOW()) AS wait FROM alert_seen WHERE search_id=$1 AND pending ORDER BY attempts DESC", [w.id]);
      assert.deepEqual(rows.map(r => r.attempts), [1, 0, 0]);
      assert.ok(rows.every(r => Number(r.wait) > 35 && Number(r.wait) < 45));
    });

    await t.test('quiet hours: listings are remembered, not sent, and not sent afterwards either', async () => {
      const hour = matching.amsHour();
      const w = await world({ quiet_from: hour, quiet_to: (hour + 1) % 24 });
      await w.check();
      w.items.vinted = [listing(1)];
      await w.check();
      assert.equal(w.sent.length, 0);
      assert.equal(await count('search_id=$1', [w.id]), 1);
      assert.equal(await w.pending(), 0);
      // Stille uren voorbij (naam of stille uren wijzigen wist de geschiedenis niet): nummer 1 komt niet alsnog, nummer 2 wel
      assert.equal((await mutate(db.pool, w.chat, w.id, { query: 'Gameboy', platforms: ['vinted'] }, 'update')).status, 200);
      w.items.vinted.unshift(listing(2));
      await w.check();
      assert.deepEqual(w.sent, ['2']);
      // Wat al in de wachtrij stond toen het stil werd, vervalt
      w.response = { ok: false, error_code: 500 };
      w.items.vinted.unshift(listing(3));
      await w.check();
      assert.equal(await w.pending(), 1);
      w.response = { ok: true };
      await q('UPDATE alert_searches SET quiet_from=$2, quiet_to=$3 WHERE id=$1', [w.id, hour, (hour + 1) % 24]);
      await q('UPDATE alert_seen SET retry_at=NOW() WHERE search_id=$1', [w.id]);
      assert.equal(await w.worker.deliver(w.id), 0);
      assert.equal(await w.pending(), 0);
      assert.deepEqual(w.sent, ['2']);
    });

    await t.test('freshness: old listings are remembered but not sent; after a long gap only provably new ones are', async () => {
      const w = await world();
      await w.check();
      const now = Date.now();
      w.items.vinted = [listing(1, { createdAt: now - 3 * 3600 * 1000 }), listing(2, { createdAt: 0 }), listing(3, { createdAt: now - 10 * 60000 }), listing(4, { createdAt: null })];
      await w.check();
      assert.deepEqual(w.sent.sort(), ['3', '4']);
      assert.equal(await count('search_id=$1', [w.id]), 4);
      // 20 minuten niet gecheckt (pauze, storing, deploy): zonder plaatsingstijd weten we niet of het nieuw is
      await q("UPDATE alert_searches SET last_checked_at=NOW() - INTERVAL '20 minutes' WHERE id=$1", [w.id]);
      w.items.vinted = [listing(5, { createdAt: null }), listing(6, { createdAt: Date.now() - 60000 })];
      await w.check();
      assert.deepEqual(w.sent.sort(), ['3', '4', '6']);
      w.items.vinted.unshift(listing(7, { createdAt: null }));
      await w.check();
      assert.deepEqual(w.sent.sort(), ['3', '4', '6', '7']); // weer op ritme: gewoon melden
    });

    await t.test('a listing that stays online is never new again, also after old history is cleaned up', async () => {
      const w = await world();
      w.items.vinted = [listing(1), listing(2)];
      await w.check();
      await q("UPDATE alert_seen SET created_at=NOW() - INTERVAL '13 days' WHERE search_id=$1", [w.id]);
      await w.check(); // staat er nog: 'gezien' wordt ververst
      await q("UPDATE alert_seen SET created_at=created_at - INTERVAL '13 days' WHERE search_id=$1 AND created_at < NOW() - INTERVAL '1 day'", [w.id]);
      await db.cleanup();
      assert.equal(await count('search_id=$1', [w.id]), 2);
      await w.check();
      assert.equal(w.sent.length, 0);
      // Opruimen haalt alleen oude, afgehandelde rijen weg en nooit iets uit de wachtrij
      await q("UPDATE alert_seen SET created_at=NOW() - INTERVAL '15 days', pending=(item_id='2') WHERE search_id=$1", [w.id]);
      await db.cleanup();
      assert.deepEqual((await q('SELECT item_id FROM alert_seen WHERE search_id=$1', [w.id])).map(r => r.item_id), ['2']);
    });

    await t.test('an edit during a check wins: stale results are not stored as the new baseline', async () => {
      const w = await world();
      w.items.vinted = [listing(1)];
      await w.check();
      const slow = w.sources.vinted.search;
      w.sources.vinted.search = async s => {
        const items = await slow(s);
        // Terwijl de scraper bezig is past de gebruiker de zoekopdracht aan
        assert.equal((await mutate(db.pool, w.chat, w.id, { query: 'Nintendo 64', platforms: ['vinted'] }, 'update')).status, 200);
        return items.concat([listing(2)]);
      };
      assert.equal(await w.check(), null);
      assert.equal(await count('search_id=$1', [w.id]), 0);
      assert.deepEqual(await w.state(), []);
      assert.equal(w.sent.length, 0);
      // Daarna gewoon opnieuw beginnen voor de nieuwe zoekterm, met een nieuwe bevestiging
      w.sources.vinted.search = async () => [listing(10, { title: 'Nintendo 64 console' })];
      await w.check();
      assert.deepEqual(await w.state(), ['vinted']);
      assert.equal(w.sent.length, 0);
      assert.equal(w.messages.length, 2);
      // Een verwijderde zoekopdracht laat niets achter en geeft geen fout
      w.sources.vinted.search = async () => { await mutate(db.pool, w.chat, w.id, {}, 'delete'); return [listing(11, { title: 'Nintendo 64 spel' })]; };
      assert.equal(await w.check(), null);
      assert.equal(await count('search_id=$1', [w.id]), 0);
    });

    await t.test('two workers at once (deploy overlap) send every notification exactly once', async () => {
      const w = await world();
      await w.check();
      const slowSend = async (chat, item) => { await new Promise(r => setTimeout(r, 5)); w.sent.push(item.id); return { ok: true }; };
      const a = createWorker(db.pool, { sendListing: slowSend }, w.sources);
      const b = createWorker(db.pool, { sendListing: slowSend }, w.sources);
      w.items.vinted = Array.from({ length: 20 }, (_, i) => listing(i + 1));
      await Promise.all([a.checkSearch({ id: w.id }), b.checkSearch({ id: w.id })]);
      for (let i = 0; i < 4; i++) await Promise.all([a.deliver(w.id), b.deliver(w.id), a.deliver(w.id)]);
      assert.equal(w.sent.length, 20);
      assert.equal(new Set(w.sent).size, 20);
      assert.equal(await w.pending(), 0);
    });

    await t.test('tick: only due searches of active subscribers, identical requests fetched once, queue drained between checks', async () => {
      await q('UPDATE alert_searches SET active=FALSE'); // alles van de eerdere subtests uit
      const a = await world({ query: 'Lego Technic' });
      const b = await world({ query: 'lego technic ' });                 // zelfde verzoek, andere gebruiker
      const c = await world({ query: 'Lego Technic', max_price: 50 });    // ander filter, dus ander verzoek
      const paused = await world({ query: 'Lego Technic' });
      const free = await world({ query: 'Lego Technic' }, 'free');
      await q('UPDATE alert_users SET paused=TRUE WHERE chat_id=$1', [paused.chat]);
      const calls = [];
      const items = [];
      const sent = [];
      const worker = createWorker(db.pool, { async sendListing(chat, item) { sent.push(chat + ':' + item.id); return { ok: true }; }, async sendMessage() { return { ok: true }; } },
        { vinted: { search: async s => { calls.push(s.query + '|' + (s.max_price == null ? '' : s.max_price)); return items.slice(); } } });
      await worker.tick();
      assert.equal(calls.length, 2);
      assert.deepEqual((await q('SELECT COUNT(*)::int n FROM alert_searches WHERE last_checked_at IS NOT NULL AND id = ANY($1)', [[a.id, b.id, c.id, paused.id, free.id]]))[0].n, 3);
      // Binnen 30 seconden is niemand aan de beurt
      await worker.tick();
      assert.equal(calls.length, 2);
      // 11 nieuwe advertenties: 8 direct, de rest bij de volgende ronde zonder dat er opnieuw gezocht hoeft te worden
      for (let i = 1; i <= 11; i++) items.push({ id: String(i), title: 'Lego Technic set ' + i, price: 40, url: 'https://example.com/' + i });
      await q("UPDATE alert_searches SET last_checked_at=NOW() - INTERVAL '31 seconds' WHERE id=$1", [a.id]);
      await worker.tick();
      assert.equal(calls.length, 3);
      assert.equal(sent.filter(s => s.startsWith(a.chat + ':')).length, 8);
      await worker.tick();
      assert.equal(calls.length, 3);
      assert.equal(sent.filter(s => s.startsWith(a.chat + ':')).length, 11);
      assert.equal(new Set(sent).size, 11);
      // 6 tot 10 termen: elke 60 seconden in plaats van 30
      await q("UPDATE alert_searches SET terms=$2, last_checked_at=NOW() - INTERVAL '45 seconds' WHERE id=$1", [a.id, ['a1', 'b1', 'c1', 'd1', 'e1', 'f1']]);
      await worker.tick();
      assert.equal(calls.length, 3);
      await q("UPDATE alert_searches SET last_checked_at=NOW() - INTERVAL '61 seconds' WHERE id=$1", [a.id]);
      await worker.tick();
      assert.equal(calls.length, 9);
      // Meting klopt met wat er gebeurde
      const m = worker.metrics();
      assert.equal(m.checks, 5);
      assert.equal(m.sent, 11);
      assert.ok(m.medianGapSec >= 31 && m.medianGapSec < 70);
      assert.ok(m.lastTick && m.lastTick.due === 1);
      assert.deepEqual(m.scrapeErrors, {});
    });
  } finally {
    await scope.close();
  }
});
