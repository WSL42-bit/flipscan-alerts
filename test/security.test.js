const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SESSION_SECRET = 'local-test-secret-never-used-in-production';
const auth = require('../src/auth');
const { cleanSearch, mutate } = require('../src/searches');
const origin = require('../src/origin');

test('sessions require signed identity, purpose and finite future expiration', () => {
  const valid = { c: '12345', exp: Date.now() + 60000, k: 'sess' };
  assert.deepEqual(auth.verify(auth.sign(valid)), valid);
  for (const payload of [{ ...valid, exp: undefined }, { ...valid, exp: '9999999999999' }, { ...valid, exp: Date.now() - 1 }, { ...valid, c: {} }, { ...valid, c: '-123' }, { ...valid, k: 'admin' }]) {
    assert.equal(auth.verify(auth.sign(payload)), null);
  }
  assert.equal(auth.verify(auth.sessionToken('12345') + 'x'), null);
});

test('malformed cookies return 401 instead of throwing', () => {
  let code;
  auth.requireUser({ headers: { cookie: 'fsa=%E0%A4%A' } }, { status(n) { code = n; return this; }, json() {} }, () => assert.fail('must not authenticate'));
  assert.equal(code, 401);
});

test('origin normalized and restricted to safe origins', () => {
  assert.equal(origin({}), 'https://flipscanalerts.nl');
  assert.equal(origin({ SITE_URL: 'https://flipscanalerts.nl/' }), 'https://flipscanalerts.nl');
  assert.equal(origin({ SITE_URL: 'http://localhost:3000' }), 'http://localhost:3000');
  for (const url of ['javascript:alert(1)', 'https://user:pass@example.com', 'https://example.com/path', 'http://example.com', 'https://example.com?x=1']) {
    assert.throws(() => origin({ SITE_URL: url }));
  }
});

test('technical Railway address never becomes the public origin by accident', () => {
  const railway = 'https://flipscan-alerts-production.up.railway.app';
  // BASE_URL op het Railway adres (zoals nu in productie): links, canonical en sitemap wijzen toch naar het eigen domein
  assert.equal(origin({ BASE_URL: railway }), 'https://flipscanalerts.nl');
  assert.equal(origin({ BASE_URL: railway + '/' }), 'https://flipscanalerts.nl');
  // Een eigen adres in BASE_URL blijft werken, SITE_URL gaat altijd voor
  assert.equal(origin({ BASE_URL: 'https://voorbeeld.nl' }), 'https://voorbeeld.nl');
  assert.equal(origin({ SITE_URL: 'https://flipscanalerts.nl', BASE_URL: railway }), 'https://flipscanalerts.nl');
  assert.equal(origin({ SITE_URL: railway }), railway);
  // Een kapotte BASE_URL mag niet stil worden genegeerd
  assert.throws(() => origin({ BASE_URL: 'https://example.com/path' }));
});

test('price filters reject coercion, inversion and integer overflow; preserve zero', () => {
  const base = { query: 'Nintendo Switch', platforms: ['vinted', 'vinted'] };
  assert.deepEqual(cleanSearch({ ...base, min_price: 0, max_price: '100' }, 'pro'), {
    query: base.query, name: null, terms: [base.query], exclude: [], platforms: ['vinted'], min: 0, max: 100,
    postcode: null, dist: null, conditions: [], delivery: null, fixed: false, qf: null, qt: null
  });
  for (const value of ['10abc', -1, true, [], 1.5, ' ', 2147483648]) assert.ok(cleanSearch({ ...base, min_price: value }, 'pro').error);
  assert.ok(cleanSearch({ ...base, min_price: 100, max_price: 0 }, 'pro').error);
});

test('search input is cleaned: terms, exclude words, location, filters and quiet hours', () => {
  const c = cleanSearch({
    name: '  Switch   deals ', terms: ['Nintendo Switch', 'nintendo switch', ' x ', 'Switch OLED', { a: 1 }, null], exclude: 'Lite, DEFECT,lite',
    platforms: ['marktplaats'], postcode: '3511 ab', distance_km: '25', conditions: ['nieuw', 'zgan', 'onzin', 'nieuw'], delivery: 'verzenden',
    fixed_only: true, quiet_from: 23, quiet_to: '7', max_price: '0'
  }, 'pro');
  assert.deepEqual(c, {
    query: 'Nintendo Switch', name: 'Switch deals', terms: ['Nintendo Switch', 'Switch OLED'], exclude: ['lite', 'defect'], platforms: ['marktplaats'], min: null, max: 0,
    postcode: '3511AB', dist: 25, conditions: ['nieuw', 'zgan'], delivery: 'verzenden', fixed: true, qf: 23, qt: 7
  });
  // Grenzen: 15 termen van 60 tekens, 20 uitsluitwoorden, naam 40 tekens
  const many = cleanSearch({ terms: Array.from({ length: 40 }, (_, i) => 'term ' + i + ' ' + 'x'.repeat(100)), exclude: Array.from({ length: 40 }, (_, i) => 'woord' + i), name: 'n'.repeat(100), platforms: ['ebay'] }, 'pro');
  assert.equal(many.terms.length, 15);
  assert.ok(many.terms.every(t => t.length <= 60));
  assert.equal(many.exclude.length, 20);
  assert.equal(many.name.length, 40);
  // Fouten
  assert.ok(cleanSearch({ terms: ['x'], platforms: ['vinted'] }, 'pro').error);
  assert.ok(cleanSearch({ query: 'Gameboy', platforms: [] }, 'pro').error);
  assert.ok(cleanSearch({ query: 'Gameboy', platforms: ['vinted', 'amazon'] }, 'pro').error);
  assert.ok(cleanSearch({ query: 'Gameboy', platforms: ['vinted'] }, 'onbekend').error);
  assert.ok(cleanSearch({ query: 'Gameboy', platforms: ['vinted'], postcode: '0000AA' }, 'pro').error);
  assert.ok(cleanSearch(null, 'pro').error);
  // Postcode zonder geldige straal, alle staten aangevinkt en gelijke stille uren betekenen 'geen filter'
  const loose = cleanSearch({ query: 'Gameboy', platforms: ['vinted'], postcode: '3511AB', distance_km: 7, conditions: ['nieuw', 'zgan', 'gebruikt'], quiet_from: 5, quiet_to: 5, fixed_only: 'true' }, 'pro');
  assert.deepEqual([loose.postcode, loose.dist, loose.conditions, loose.qf, loose.qt, loose.fixed], [null, null, [], null, null, false]);
});

function fakePool(existing, count = 0) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT tier')) return { rows: [{ tier: 'pro' }] };
      if (sql.startsWith('SELECT *')) return { rows: existing ? [existing] : [] };
      if (sql.startsWith('SELECT COUNT')) return { rows: [{ n: count }] };
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ sql: 'release' }); }
  };
  return { calls, connect: async () => client };
}

test('foreign/missing search cannot be edited, paused, resumed or deleted, nor lose history', async () => {
  for (const [method, body] of [['update', { query: 'Nintendo', platforms: ['vinted'] }], ['update', { active: true }], ['update', { active: false }], ['delete', {}]]) {
    const pool = fakePool(null);
    assert.equal((await mutate(pool, '123', '9', body, method)).status, 404);
    assert.ok(!pool.calls.some(c => /^(UPDATE|DELETE|INSERT)/.test(c.sql)));
    assert.ok(pool.calls.some(c => c.sql === 'ROLLBACK'));
    assert.equal(pool.calls.at(-1).sql, 'release');
  }
});

test('owner update resets history only within locked transaction', async () => {
  const pool = fakePool({ active: true });
  assert.equal((await mutate(pool, '123', '9', { query: 'Nintendo', platforms: ['vinted'] }, 'update')).status, 200);
  assert.ok(pool.calls.some(c => c.sql.endsWith('FOR UPDATE')));
  assert.ok(pool.calls.some(c => c.sql.startsWith('DELETE FROM alert_seen')));
  assert.ok(pool.calls.some(c => c.sql === 'COMMIT'));
});

test('active limit enforced but idempotent activation allowed', async () => {
  assert.equal((await mutate(fakePool({ active: false }, 25), '123', '9', { active: true }, 'update')).status, 403);
  assert.equal((await mutate(fakePool({ active: true }, 25), '123', '9', { active: true }, 'update')).status, 200);
});

test('renaming or changing quiet hours keeps history; changing what is searched resets it', async () => {
  const row = { active: true, query: 'Nintendo', terms: ['Nintendo'], exclude: [], platforms: ['vinted'], min_price: null, max_price: null, conditions: [], fixed_only: false };
  const same = fakePool(row);
  assert.equal((await mutate(same, '123', '9', { name: 'Nieuwe naam', query: 'Nintendo', platforms: ['vinted'], quiet_from: 23, quiet_to: 7 }, 'update')).status, 200);
  assert.ok(same.calls.some(c => c.sql.startsWith('UPDATE alert_searches SET query')));
  assert.ok(!same.calls.some(c => c.sql.startsWith('DELETE')));
  const changed = fakePool(row);
  assert.equal((await mutate(changed, '123', '9', { query: 'Nintendo', platforms: ['vinted'], max_price: 50 }, 'update')).status, 200);
  assert.ok(changed.calls.some(c => c.sql.startsWith('DELETE FROM alert_seen')));
  assert.ok(changed.calls.some(c => c.sql.startsWith('DELETE FROM alert_platform_state')));
});

test('ids that are not a plain positive integer never reach the database', async () => {
  for (const id of ['0', '-1', '1 OR 1=1', '9'.repeat(30), '2147483648', '1.5', '']) {
    const pool = fakePool({ active: true });
    assert.equal((await mutate(pool, '123', id, { active: false }, 'update')).status, 404);
    assert.equal(pool.calls.length, 0);
  }
});

test('free users cannot create or activate searches', async () => {
  const pool = fakePool({ active: false });
  const base = pool.connect;
  pool.connect = async () => {
    const client = await base();
    const query = client.query;
    client.query = (sql, params) => sql.startsWith('SELECT tier') ? Promise.resolve({ rows: [{ tier: 'free' }] }) : query(sql, params);
    return client;
  };
  assert.equal((await mutate(pool, '123', null, { query: 'Nintendo', platforms: ['vinted'] }, 'create')).status, 403);
  assert.equal((await mutate(pool, '123', '9', { active: true }, 'update')).status, 403);
  assert.equal((await mutate(pool, '123', '9', { active: false }, 'update')).status, 200);
  assert.ok(!pool.calls.some(c => c.sql.startsWith('INSERT')));
});

test('importing app does not start database, webhooks or jobs', () => {
  const db = require('../src/db');
  const started = [];
  const guards = [[db, 'init'], [require('../src/worker'), 'start'], [require('../src/livefeed'), 'start'], [require('../src/growth'), 'start'],
    [require('../src/growth'), 'init'], [require('../src/video'), 'start'], [require('../src/telegram'), 'call']];
  const originals = guards.map(([mod, key]) => mod[key]);
  guards.forEach(([mod, key]) => { mod[key] = () => { started.push(key); }; });
  const listen = require('http').Server.prototype.listen;
  require('http').Server.prototype.listen = function () { started.push('listen'); return this; };
  try {
    const loaded = require('../index');
    assert.equal(typeof loaded.app, 'function');
    assert.equal(typeof loaded.start, 'function');
    assert.deepEqual(started, []);
  } finally {
    guards.forEach(([mod, key], i) => { mod[key] = originals[i]; });
    require('http').Server.prototype.listen = listen;
  }
});
