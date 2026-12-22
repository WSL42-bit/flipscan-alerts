// Groei tegen een echte PostgreSQL: bronmeting bij /start, het /stats rapport en de eenmalige statusaanvulling.
const test = require('node:test');
const assert = require('node:assert/strict');
const { url, scopedDatabase } = require('./helpers/pg');

test('growth with PostgreSQL', { skip: !url }, async t => {
  delete process.env.STRIPE_PRICE_MONTHLY;
  delete process.env.FOUNDER_ENABLED;
  const scope = await scopedDatabase('groei');
  const db = scope.db;
  const growth = require('../src/growth');
  const q = (sql, params) => db.pool.query(sql, params).then(r => r.rows);
  const user = async id => (await q('SELECT source, referred_by, sub_status, tier, paid_since FROM alert_users WHERE chat_id=$1', [id]))[0];
  try {
    await t.test('/start records where a new user came from, once', async () => {
      await q("INSERT INTO alert_users(chat_id, ref_code) VALUES (1, 'ABC123'), (2, NULL), (3, NULL), (4, NULL), (5, NULL), (6, NULL)");
      await growth.onStart(2, 'src_tiktok', true);
      assert.equal((await user(2)).source, 'tiktok');
      await growth.onStart(2, 'src_instagram', true);            // eerste bron blijft staan
      assert.equal((await user(2)).source, 'tiktok');
      await growth.onStart(3, 'src_tiktok', false);               // bestaande gebruiker: niets
      assert.equal((await user(3)).source, null);
      await growth.onStart(3, '', true);                          // geen bron meegegeven: niets
      assert.equal((await user(3)).source, null);
      await growth.onStart(4, 'ref_abc123', true);                // via de link van gebruiker 1
      assert.deepEqual([(await user(4)).source, (await user(4)).referred_by], ['referral', '1']);
      await growth.onStart(1, 'ref_ABC123', true);                // jezelf uitnodigen telt niet
      assert.equal((await user(1)).referred_by, null);
      await growth.onStart(5, 'ref_BESTAATNIET', true);
      assert.equal((await user(5)).referred_by, null);
      await growth.onStart(6, "src_<b>'; DROP TABLE x;--", true); // alleen letters, cijfers, _ en -
      assert.equal((await user(6)).source, 'bDROPTABLEx--');
    });

    await t.test('founder deal stays off without FOUNDER_ENABLED', async () => {
      assert.equal(await growth.founderLeft(), 0);
    });

    await t.test('/stats counts from the subscription status and shows what the worker measured', async () => {
      await q("UPDATE alert_users SET sub_status='active', plan_interval='month', tier='pro' WHERE chat_id IN (2, 4)");
      await q("UPDATE alert_users SET sub_status='active', plan_interval='week', tier='pro' WHERE chat_id=3");
      await q("UPDATE alert_users SET sub_status='trialing', tier='pro' WHERE chat_id=5");
      await q("UPDATE alert_users SET sub_status='canceled' WHERE chat_id=6");
      const text = await growth.statsText();
      assert.ok(text.includes('💰 Betalend: <b>3</b> / 100 doel'));
      assert.ok(text.includes('🧪 In proef: 1'));
      assert.ok(text.includes('📈 MRR: €52'));                    // 2 x 14,99 + 4,99 x 52 / 12
      assert.ok(text.includes('↩️ Gestopt: 1'));
      assert.ok(text.includes('🤝 Via referral: 1'));
      assert.ok(text.includes('· tiktok: 1 / 1'));
      assert.ok(text.includes('🔁 Checks laatste uur: 0, mediane vertraging onbekend'));
      assert.ok(text.includes('📨 Meldingen laatste uur: 0'));
      assert.ok(!/[\u2013\u2014]/.test(text));                    // geen gedachtestreepjes
    });

    await t.test('subscribers from before the status column get their status from Stripe once, access is never touched', async () => {
      await q("INSERT INTO alert_users(chat_id, tier, stripe_subscription_id, sub_status) VALUES (10, 'pro', 'sub_10', NULL), (11, 'pro', 'sub_11', NULL), (12, 'pro', 'sub_12', 'active'), (13, 'free', NULL, NULL)");
      const asked = [];
      const stripe = { subscriptions: { async retrieve(id) { asked.push(id); return { sub_10: { status: 'active', trial_end: 1700000000 }, sub_11: { status: 'canceled' } }[id]; } } };
      await growth.init(stripe);
      assert.deepEqual(asked.sort(), ['sub_10', 'sub_11']);
      const a = await user(10), b = await user(11);
      assert.deepEqual([a.sub_status, a.tier, a.paid_since.toISOString()], ['active', 'pro', '2023-11-14T22:13:20.000Z']);
      assert.deepEqual([b.sub_status, b.tier, b.paid_since], ['canceled', 'pro', null]); // alleen gemeld in de log, niet zelf omgezet
      await growth.init(stripe);
      assert.equal(asked.length, 2);                               // tweede start vraagt niets meer op
      // Stripe kent één abonnement niet: dat mag de start niet breken en de anderen niet tegenhouden
      await q("INSERT INTO alert_users(chat_id, tier, stripe_subscription_id) VALUES (14, 'pro', 'sub_weg'), (15, 'pro', 'sub_15')");
      await growth.init({ subscriptions: { async retrieve(id) { if (id === 'sub_weg') throw new Error('No such subscription'); return { status: 'trialing' }; } } });
      assert.equal((await user(14)).sub_status, null);
      assert.equal((await user(15)).sub_status, 'trialing');
    });
  } finally {
    await scope.close();
  }
});
