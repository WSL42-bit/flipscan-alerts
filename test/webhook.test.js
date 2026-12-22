// Stripe webhook met nep-Stripe en nep-Telegram.
// Eerst zonder database (afwijzen, dubbel, fout), daarna tegen een echte PostgreSQL: precies één keer verwerken,
// terugdraaien bij een fout en de juiste eindstand als events in de verkeerde volgorde binnenkomen.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SESSION_SECRET = 'local-test-secret-never-used-in-production';
const { url, scopedDatabase } = require('./helpers/pg');
const createApp = require('../src/app');

const ENV = { STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_WEEKLY: 'price_week', STRIPE_PRICE_MONTHLY: 'price_month', TELEGRAM_BOT_TOKEN: '1:test' };

function fakes() {
  const subs = {};
  const sent = [];
  const stripe = {
    retrieved: 0,
    failNext: null,
    webhooks: {
      constructEvent(body, signature, secret) {
        if (!Buffer.isBuffer(body) || signature !== 'geldig' || secret !== ENV.STRIPE_WEBHOOK_SECRET) throw new Error('No signatures found matching the expected signature');
        return JSON.parse(body.toString());
      }
    },
    subscriptions: {
      async retrieve(id) {
        stripe.retrieved++;
        if (stripe.failNext) { const e = stripe.failNext; stripe.failNext = null; throw e; }
        if (!subs[id]) throw Object.assign(new Error('No such subscription: ' + id), { code: 'resource_missing' });
        return subs[id];
      }
    }
  };
  const telegram = { webhookSecret: () => 'x', esc: s => s, async sendMessage(chatId, text, extra) { sent.push({ chatId: String(chatId), text, extra }); return { ok: true }; } };
  return { subs, sent, stripe, telegram };
}
const sub = (id, status, extra = {}) => ({ id, status, customer: 'cus_' + id, metadata: {}, items: { data: [{ price: { id: 'price_week', recurring: { interval: 'week' } } }] }, ...extra });
const monthly = { items: { data: [{ price: { id: 'price_month', recurring: { interval: 'month' } } }] } };
const checkout = (id, chatId, s, trial = '1', interval = 'week') => ({ id, type: 'checkout.session.completed', data: { object: { client_reference_id: String(chatId), customer: s.customer, subscription: s.id, metadata: { interval, trial } } } });
const subEvent = (id, type, object) => ({ id, type: 'customer.subscription.' + type, data: { object } });

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (event, signature = 'geldig') => {
    const res = await fetch(base + '/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', 'stripe-signature': signature }, body: JSON.stringify(event) });
    await new Promise(r => setTimeout(r, 25)); // het Telegram bericht gaat pas na het antwoord weg
    return res;
  };
  try { return await fn(post); } finally { await new Promise(r => server.close(r)); }
}

test('webhook without database: refuses when unconfigured or unsigned, skips duplicates, reports failures', async () => {
  const f = fakes();
  const deps = { telegram: f.telegram, growth: {}, livefeed: {}, video: {} };
  const event = checkout('evt_1', 77, sub('sub_1', 'trialing'));
  f.subs.sub_1 = sub('sub_1', 'trialing');

  // Geen Stripe of geen webhook secret: 503, er wordt niets aangenomen
  const none = { async query() { assert.fail('database mag niet geraakt worden'); }, async connect() { assert.fail('database mag niet geraakt worden'); } };
  await withServer(createApp({ ...deps, pool: none, stripe: null, env: ENV }), async post => assert.equal((await post(event)).status, 503));
  await withServer(createApp({ ...deps, pool: none, stripe: f.stripe, env: { ...ENV, STRIPE_WEBHOOK_SECRET: '' } }), async post => assert.equal((await post(event)).status, 503));
  // Verkeerde handtekening: 400
  await withServer(createApp({ ...deps, pool: none, stripe: f.stripe, env: ENV }), async post => {
    const res = await post(event, 'vervalst');
    assert.equal(res.status, 400);
    assert.ok((await res.text()).startsWith('Webhook fout:'));
  });

  // Al verwerkt: 200 zonder Stripe te raadplegen, zonder transactie en zonder bericht
  const seen = { async query(sql) { return sql.startsWith('SELECT 1 FROM stripe_events') ? { rows: [{}] } : assert.fail(sql); }, async connect() { assert.fail('geen transactie bij een dubbel event'); } };
  await withServer(createApp({ ...deps, pool: seen, stripe: f.stripe, env: ENV }), async post => {
    const res = await post(event);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { received: true });
  });
  assert.equal(f.stripe.retrieved, 0);

  // Database of Stripe werkt niet: 500, zodat Stripe het later opnieuw aflevert. Geen bericht.
  const broken = { async query() { return { rows: [] }; }, async connect() { throw new Error('database weg'); } };
  await withServer(createApp({ ...deps, pool: broken, stripe: f.stripe, env: ENV }), async post => {
    assert.equal((await post(event)).status, 500);
    f.stripe.failNext = new Error('Stripe timeout');
    assert.equal((await post(event)).status, 500);
  });
  assert.equal(f.sent.length, 0);
});

test('webhook with PostgreSQL', { skip: !url }, async t => {
  const scope = await scopedDatabase('stripe');
  const db = scope.db;
  const f = fakes();
  // Pool die één keer kan falen op een gekozen statement, om midden in de transactie een fout te maken
  let failOn = null;
  const pool = {
    query: (sql, params) => db.pool.query(sql, params),
    async connect() {
      const client = await db.pool.connect();
      return { release: () => client.release(), query(sql, params) { if (failOn && failOn.test(sql)) { failOn = null; return Promise.reject(new Error('verbinding verbroken')); } return client.query(sql, params); } };
    }
  };
  const app = createApp({ pool, stripe: f.stripe, telegram: f.telegram, growth: {}, livefeed: {}, video: {}, env: ENV });
  const user = async id => (await db.pool.query('SELECT tier, plan_interval, stripe_customer_id, stripe_subscription_id, sub_status, paid_since FROM alert_users WHERE chat_id=$1', [id])).rows[0];
  const events = async () => (await db.pool.query('SELECT COUNT(*)::int n FROM stripe_events')).rows[0].n;
  try {
    await db.pool.query("INSERT INTO alert_users(chat_id) VALUES (301),(302),(303),(304)");
    await db.pool.query("INSERT INTO alert_searches(chat_id, query, platforms, active) SELECT 301, 'zoek ' || g, '{vinted}', FALSE FROM generate_series(1, 30) g");
    await withServer(app, async post => {
      await t.test('checkout makes the user pro, turns searches on (max 25) and says so once', async () => {
        f.subs.sub_a = sub('sub_a', 'trialing');
        const event = checkout('evt_checkout_a', 301, f.subs.sub_a);
        assert.equal((await post(event)).status, 200);
        const u = await user(301);
        assert.deepEqual([u.tier, u.plan_interval, u.stripe_customer_id, u.stripe_subscription_id, u.sub_status, u.paid_since], ['pro', 'week', 'cus_sub_a', 'sub_a', 'trialing', null]);
        assert.equal((await db.pool.query('SELECT COUNT(*)::int n FROM alert_searches WHERE chat_id=301 AND active')).rows[0].n, 25);
        assert.equal(f.sent.length, 1);
        assert.equal(f.sent[0].chatId, '301');
        assert.ok(f.sent[0].text.startsWith('🎉 Je abonnement is actief (eerste 2 dagen gratis). Stel nu je zoekopdrachten in, je kan er 25 maken.'));
        assert.ok(f.sent[0].text.includes('€21,62 per maand') && f.sent[0].text.includes('€14,99') && f.sent[0].text.includes('€6,63'));
        assert.ok(f.sent[0].extra.reply_markup.inline_keyboard[0][0].url.startsWith('https://flipscanalerts.nl/login?t='));
        // Stripe levert hetzelfde event nog twee keer af (ook tegelijk): geen tweede verwerking, geen tweede bericht
        const again = await Promise.all([post(event), post(event)]);
        assert.deepEqual(again.map(r => r.status), [200, 200]);
        assert.equal(f.sent.length, 1);
        assert.equal(await events(), 1);
      });

      await t.test('trial ends: status active sets paid_since once, plan follows the real price, no message', async () => {
        f.subs.sub_a = sub('sub_a', 'active', monthly);
        assert.equal((await post(subEvent('evt_a_active', 'updated', sub('sub_a', 'trialing')))).status, 200);
        const u = await user(301);
        assert.deepEqual([u.tier, u.plan_interval, u.sub_status], ['pro', 'month', 'active']);
        assert.ok(u.paid_since instanceof Date);
        await post(subEvent('evt_a_active_2', 'updated', f.subs.sub_a));
        assert.equal((await user(301)).paid_since.getTime(), u.paid_since.getTime());
        assert.equal(f.sent.length, 1);
      });

      await t.test('failure rolls everything back and answers 500; the retry then succeeds', async () => {
        f.subs.sub_a = sub('sub_a', 'past_due', monthly);
        const event = subEvent('evt_a_past_due', 'updated', f.subs.sub_a);
        const before = await events();
        failOn = /^UPDATE alert_users SET tier/;
        assert.equal((await post(event)).status, 500);
        assert.equal(await events(), before);              // event niet vastgelegd
        assert.equal((await user(301)).tier, 'pro');       // gebruiker ongewijzigd
        assert.equal(f.sent.length, 1);                    // geen bericht
        f.stripe.failNext = new Error('Stripe timeout');
        assert.equal((await post(event)).status, 500);
        assert.equal(await events(), before);
        assert.equal((await post(event)).status, 200);     // Stripe probeert opnieuw
        const u = await user(301);
        assert.deepEqual([u.tier, u.plan_interval, u.sub_status], ['free', null, 'past_due']);
        assert.equal(f.sent.length, 2);
        assert.equal(f.sent[1].text, 'Je abonnement is gestopt, meldingen staan uit. Je zoekopdrachten blijven bewaard.');
      });

      await t.test('out of order: an old event cannot bring a cancelled subscription back', async () => {
        f.subs.sub_a = sub('sub_a', 'canceled', monthly);
        assert.equal((await post(subEvent('evt_a_deleted', 'deleted', f.subs.sub_a))).status, 200);
        assert.equal((await user(301)).sub_status, 'canceled');
        // Een ouder event dat nog 'active' zegt komt te laat binnen: de stand bij Stripe telt
        assert.equal((await post(subEvent('evt_a_late', 'updated', sub('sub_a', 'active', monthly)))).status, 200);
        const u = await user(301);
        assert.deepEqual([u.tier, u.sub_status], ['free', 'canceled']);
        assert.equal(f.sent.length, 2);                    // al free: niet nog een keer 'gestopt'
      });

      await t.test('subscription event before checkout finds the user through metadata', async () => {
        f.subs.sub_b = sub('sub_b', 'trialing', { metadata: { chat_id: '302' } });
        assert.equal((await post(subEvent('evt_b_created', 'updated', f.subs.sub_b))).status, 200);
        let u = await user(302);
        assert.deepEqual([u.tier, u.stripe_customer_id, u.stripe_subscription_id, u.sub_status], ['pro', 'cus_sub_b', 'sub_b', 'trialing']);
        assert.equal(f.sent.length, 2);
        assert.equal((await post(checkout('evt_checkout_b', 302, f.subs.sub_b, '1', 'month'))).status, 200);
        u = await user(302);
        assert.deepEqual([u.tier, u.plan_interval], ['pro', 'week']); // de echte prijs wint van de metadata
        assert.equal(f.sent.length, 3);
        assert.equal(f.sent[2].chatId, '302');
      });

      await t.test('an old cancelled subscription cannot switch off a running new one', async () => {
        await db.pool.query("UPDATE alert_users SET tier='pro', plan_interval='month', stripe_customer_id='cus_c', stripe_subscription_id='sub_new', sub_status='active' WHERE chat_id=303");
        f.subs.sub_old = sub('sub_old', 'canceled', { customer: 'cus_c' });
        assert.equal((await post(subEvent('evt_old_deleted', 'deleted', f.subs.sub_old))).status, 200);
        const u = await user(303);
        assert.deepEqual([u.tier, u.stripe_subscription_id, u.sub_status], ['pro', 'sub_new', 'active']);
        assert.equal(f.sent.length, 3);
      });

      await t.test('checkout that arrives after the subscription already ended gives no access and no welcome', async () => {
        f.subs.sub_d = sub('sub_d', 'incomplete_expired');
        assert.equal((await post(checkout('evt_checkout_d', 304, f.subs.sub_d, '0'))).status, 200);
        assert.equal((await user(304)).tier, 'free');
        assert.equal(f.sent.length, 3);
      });

      await t.test('unknown users, unknown event types and strange input are accepted without side effects', async () => {
        const before = JSON.stringify((await db.pool.query('SELECT * FROM alert_users ORDER BY chat_id')).rows);
        f.subs.sub_x = sub('sub_x', 'active');
        assert.equal((await post(subEvent('evt_x', 'updated', f.subs.sub_x))).status, 200);
        assert.equal((await post(checkout('evt_y', '999999', f.subs.sub_x))).status, 200);
        assert.equal((await post(checkout('evt_z', "1; DROP TABLE alert_users", f.subs.sub_x))).status, 200);
        assert.equal((await post({ id: 'evt_invoice', type: 'invoice.paid', data: { object: { id: 'in_1' } } })).status, 200);
        // Abonnement dat Stripe niet meer kent: dan telt wat het event zegt
        assert.equal((await post(subEvent('evt_gone', 'deleted', sub('sub_gone', 'canceled')))).status, 200);
        assert.equal(JSON.stringify((await db.pool.query('SELECT * FROM alert_users ORDER BY chat_id')).rows), before);
        assert.equal(f.sent.length, 3);
      });
    });
  } finally {
    await scope.close();
  }
});
