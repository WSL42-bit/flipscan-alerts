// De overstap van de oude naar de nieuwe database, tegen een echte PostgreSQL.
// Bewijst dat een bestaande productiedatabase veilig wordt bijgewerkt: niets weg, geen golf van oude meldingen.
const test = require('node:test');
const assert = require('node:assert/strict');
const { url, scopedDatabase } = require('./helpers/pg');

// Het schema zoals de allereerste versie het aanmaakte, zonder alles wat er later bij kwam
const OLD_SCHEMA =
  "CREATE TABLE alert_users (chat_id BIGINT PRIMARY KEY, username TEXT, first_name TEXT, tier TEXT NOT NULL DEFAULT 'free', stripe_customer_id TEXT, stripe_subscription_id TEXT, paused BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());" +
  'CREATE TABLE alert_searches (id SERIAL PRIMARY KEY, chat_id BIGINT NOT NULL REFERENCES alert_users(chat_id) ON DELETE CASCADE, query TEXT NOT NULL, platforms TEXT[] NOT NULL, min_price INTEGER, max_price INTEGER, active BOOLEAN NOT NULL DEFAULT TRUE, seeded BOOLEAN NOT NULL DEFAULT FALSE, last_checked_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());' +
  'CREATE TABLE alert_seen (search_id INTEGER NOT NULL REFERENCES alert_searches(id) ON DELETE CASCADE, platform TEXT NOT NULL, item_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (search_id, platform, item_id));';

test('database migration with PostgreSQL', { skip: !url }, async t => {
  const scope = await scopedDatabase('migratie');
  const db = scope.db;
  const { createWorker } = require('../src/worker');
  const q = (sql, params) => db.pool.query(sql, params).then(r => r.rows);
  const state = async () => (await q('SELECT search_id, platform FROM alert_platform_state ORDER BY 1, 2')).map(r => r.search_id + ':' + r.platform);
  try {
    await t.test('starting twice changes nothing and never fails', async () => {
      await db.init();
      await db.init();
      assert.deepEqual((await q('SELECT id FROM schema_migrations ORDER BY 1')).map(r => r.id), db.MIGRATIONS.map(m => m.id).sort());
    });

    await t.test('platform baseline comes from evidence only; a max price of 0 keeps meaning no maximum', async () => {
      await q("INSERT INTO alert_users(chat_id, tier) VALUES (1, 'pro')");
      const add = async (platforms, seeded, extra = {}) => (await q('INSERT INTO alert_searches(chat_id, query, platforms, seeded, min_price, max_price, last_checked_at) VALUES (1, $1, $2, $3, $4, $5, NOW()) RETURNING id',
        ['Gameboy', platforms, seeded, extra.min == null ? null : extra.min, extra.max == null ? null : extra.max]))[0].id;
      const seen = (id, platform, n) => q('INSERT INTO alert_seen(search_id, platform, item_id) SELECT $1, $2, $2 || g FROM generate_series(1, $3::int) g', [id, platform, n]);
      // A: draait al lang. De oude start vulde álle platforms in, ook eBay dat nog nooit gelukt was.
      const A = await add(['vinted', 'marktplaats', 'ebay'], true);
      await seen(A, 'vinted', 5); await seen(A, 'marktplaats', 5);
      await q("INSERT INTO alert_platform_state(search_id, platform) VALUES ($1,'vinted'),($1,'marktplaats'),($1,'ebay')", [A]);
      // B: aangemaakt na de laatste herstart, dus zonder rijen, maar wel met geschiedenis
      const B = await add(['vinted'], true, { max: 0 });
      await seen(B, 'vinted', 3);
      // C: eerste check nog niet klaar (niet seeded): geen baseline, ook al staan er rijen
      const C = await add(['vinted'], false, { min: 0, max: 100 });
      await seen(C, 'vinted', 2);
      // D: geschiedenis van een platform dat niet meer bij de zoekopdracht hoort
      const D = await add(['marktplaats'], true);
      await seen(D, 'vinted', 2);

      // Eerste start van de nieuwe versie
      await q('DELETE FROM schema_migrations');
      await db.init();
      assert.deepEqual(await state(), [A + ':marktplaats', A + ':vinted', B + ':vinted']);
      assert.equal((await q('SELECT COUNT(*)::int n FROM alert_seen'))[0].n, 17); // geschiedenis onaangetast
      assert.deepEqual(await q('SELECT min_price, max_price FROM alert_searches WHERE id = ANY($1) ORDER BY id', [[B, C]]), [{ min_price: null, max_price: null }, { min_price: 0, max_price: 100 }]);

      // Wat de nieuwe worker daarmee doet: eBay komt voor het eerst door met 30 advertenties zonder datum
      const sent = [];
      const items = { vinted: [], marktplaats: [], ebay: Array.from({ length: 30 }, (_, i) => ({ id: 'e' + i, title: 'Gameboy ' + i, price: 20, url: 'https://example.com/e' + i })) };
      const worker = createWorker(db.pool, { async sendListing(chat, item) { sent.push(item.id); return { ok: true }; }, async sendMessage() { assert.fail('geen tweede bevestiging voor een bestaande zoekopdracht'); } },
        { vinted: { search: async () => items.vinted }, marktplaats: { search: async () => items.marktplaats }, ebay: { search: async () => items.ebay } });
      await worker.checkSearch({ id: A });
      assert.deepEqual(sent, []); // stil opgeslagen, geen 30 meldingen
      assert.ok((await state()).includes(A + ':ebay'));
      // Vinted en Marktplaats lopen gewoon door: wat al gezien was blijft gezien, wat nieuw is wordt gemeld
      items.vinted = [{ id: 'vinted1', title: 'Gameboy oud', price: 20, url: 'https://example.com/1' }, { id: 'nieuw', title: 'Gameboy nieuw', price: 20, url: 'https://example.com/2' }];
      items.ebay.unshift({ id: 'e-nieuw', title: 'Gameboy net geplaatst', price: 20, url: 'https://example.com/3' });
      await worker.checkSearch({ id: A });
      assert.deepEqual(sent.sort(), ['e-nieuw', 'nieuw']);

      // Tweede start: de migratie draait niet opnieuw. Een lege baseline van de nieuwe worker en een bewuste 0 blijven staan.
      const E = await add(['vinted'], true, { max: 0 });
      await q("INSERT INTO alert_platform_state(search_id, platform) VALUES ($1, 'vinted')", [E]);
      const before = await state();
      await db.init();
      assert.deepEqual(await state(), before);
      assert.equal((await q('SELECT max_price FROM alert_searches WHERE id=$1', [E]))[0].max_price, 0);
    });

    await t.test('a database from the very first version gets every new column and table, and keeps its data', async () => {
      const schema = scope.schema + '_oud';
      await q('CREATE SCHEMA ' + schema);
      const scoped = new URL(url);
      scoped.searchParams.set('options', '-c search_path=' + schema);
      const old = db.createPool(scoped.toString());
      try {
        await old.query(OLD_SCHEMA);
        await old.query("INSERT INTO alert_users(chat_id, tier, stripe_customer_id) VALUES (7, 'pro', 'cus_7')");
        await old.query("INSERT INTO alert_searches(chat_id, query, platforms, seeded) VALUES (7, 'Gameboy', '{vinted}', TRUE)");
        await old.query("INSERT INTO alert_seen(search_id, platform, item_id) VALUES (1, 'vinted', 'a')");
        await db.init(old);
        await db.init(old);
        const user = (await old.query('SELECT * FROM alert_users')).rows[0];
        assert.deepEqual([user.tier, user.stripe_customer_id, user.sub_status, user.source, user.founder, user.pending_credit_cents], ['pro', 'cus_7', null, null, false, 0]);
        const search = (await old.query('SELECT * FROM alert_searches')).rows[0];
        assert.deepEqual([search.query, search.terms, search.fixed_only, search.quiet_from], ['Gameboy', null, false, null]);
        const row = (await old.query('SELECT * FROM alert_seen')).rows[0];
        assert.deepEqual([row.pending, row.attempts, row.payload], [false, 0, null]);
        assert.deepEqual((await old.query('SELECT platform FROM alert_platform_state')).rows, [{ platform: 'vinted' }]);
        for (const table of ['stripe_events', 'growth_kv', 'channel_posts', 'schema_migrations']) await old.query('SELECT 1 FROM ' + table);
        // Oude zoekopdracht zonder 'terms' werkt in de nieuwe worker
        const sent = [];
        const worker = createWorker(old, { async sendListing(chat, item) { sent.push(item.id); return { ok: true }; } }, { vinted: { search: async () => [{ id: 'a', title: 'Gameboy', price: 1, url: 'x' }, { id: 'b', title: 'Gameboy', price: 1, url: 'y' }] } });
        await worker.checkSearch({ id: 1 });
        assert.deepEqual(sent, ['b']);
      } finally {
        await old.end();
        await q('DROP SCHEMA ' + schema + ' CASCADE');
      }
    });
  } finally {
    await scope.close();
  }
});
