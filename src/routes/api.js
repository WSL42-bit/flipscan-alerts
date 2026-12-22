// API voor het dashboard en de site. Alles onder /api/, ingelogd via de sessiecookie (behalve live-feed, status en founder).
var express = require('express');
var searches = require('../searches');
var wrap = require('./util').wrap;

var SEARCH_COLUMNS = 'id, name, query, terms, exclude, platforms, min_price, max_price, postcode, distance_km, conditions, delivery, fixed_only, quiet_from, quiet_to, active, last_checked_at';

module.exports = function (ctx) {
  var router = express.Router();
  var pool = ctx.pool, config = ctx.config, need = ctx.auth.requireUser;

  function send(res, r) {
    if (r.status === 200) return res.json(r.data);
    res.status(r.status).json({ error: r.error });
  }

  router.get('/api/me', need, wrap(async function (req, res) {
    var user = (await pool.query('SELECT chat_id, username, first_name, tier, plan_interval, paused, stripe_customer_id FROM alert_users WHERE chat_id=$1', [req.chatId])).rows[0];
    if (!user) return res.status(404).json({ error: 'Gebruiker niet gevonden' });
    res.json({
      user: user, tier: config.TIERS[user.tier], plans: config.PLANS, trialDays: config.TRIAL_DAYS,
      trialAvailable: !user.stripe_customer_id, hasBilling: !!user.stripe_customer_id, limits: config.LIMITS
    });
  }));

  // ---------- Zoekopdrachten (controle en schrijven gebeurt in src/searches.js) ----------
  router.get('/api/searches', need, wrap(async function (req, res) {
    res.json((await pool.query('SELECT ' + SEARCH_COLUMNS + ' FROM alert_searches WHERE chat_id=$1 ORDER BY created_at, id', [req.chatId])).rows);
  }));
  router.post('/api/searches', need, wrap(async function (req, res) {
    send(res, await searches.mutate(pool, req.chatId, null, req.body, 'create'));
  }));
  router.patch('/api/searches/:id', need, wrap(async function (req, res) {
    send(res, await searches.mutate(pool, req.chatId, req.params.id, req.body, 'update'));
  }));
  router.delete('/api/searches/:id', need, wrap(async function (req, res) {
    send(res, await searches.mutate(pool, req.chatId, req.params.id, {}, 'delete'));
  }));

  router.post('/api/pause', need, wrap(async function (req, res) {
    await pool.query('UPDATE alert_users SET paused=$1 WHERE chat_id=$2', [!!(req.body && req.body.paused), req.chatId]);
    res.json({ ok: true });
  }));

  // ---------- Betalen ----------
  router.post('/api/checkout', need, wrap(async function (req, res) {
    var stripe = ctx.stripe;
    var interval = req.body && req.body.interval === 'month' ? 'month' : 'week';
    var price = ctx.env[config.PLANS[interval].envKey];
    if (!stripe || !price) return res.status(503).json({ error: 'Betalingen nog niet ingesteld' });
    try {
      var u = (await pool.query('SELECT stripe_customer_id, stripe_subscription_id, tier FROM alert_users WHERE chat_id=$1', [req.chatId])).rows[0];
      if (!u) return res.status(404).json({ error: 'Gebruiker niet gevonden' });

      // Al actief? Dan direct wisselen tussen week en maand
      if (u.stripe_subscription_id && u.tier === 'pro') {
        var sub = await stripe.subscriptions.retrieve(u.stripe_subscription_id);
        if (sub.items.data[0].price.id !== price) {
          await stripe.subscriptions.update(sub.id, { items: [{ id: sub.items.data[0].id, price: price }], proration_behavior: 'create_prorations' });
        }
        await pool.query('UPDATE alert_users SET plan_interval=$1 WHERE chat_id=$2', [interval, req.chatId]);
        return res.json({ url: '/dashboard?upgraded=1' });
      }

      // Proefperiode alleen voor wie nog nooit een abonnement had
      var trial = !u.stripe_customer_id;
      var site = ctx.origin();
      var subscription = { metadata: { chat_id: String(req.chatId) } };
      if (trial) subscription.trial_period_days = config.TRIAL_DAYS;
      var params = {
        mode: 'subscription',
        line_items: [{ price: price, quantity: 1 }],
        client_reference_id: String(req.chatId),
        payment_method_collection: 'always',
        metadata: { interval: interval, trial: trial ? '1' : '0' },
        subscription_data: subscription,
        allow_promotion_codes: true,
        success_url: site + '/dashboard?upgraded=1',
        cancel_url: site + '/dashboard'
      };
      if (u.stripe_customer_id) params.customer = u.stripe_customer_id;
      var session = await stripe.checkout.sessions.create(params);
      res.json({ url: session.url });
    } catch (e) {
      console.error('checkout:', e.message);
      res.status(500).json({ error: 'Kon betaling niet starten' });
    }
  }));

  router.post('/api/portal', need, wrap(async function (req, res) {
    if (!ctx.stripe) return res.status(503).json({ error: 'Betalingen nog niet ingesteld' });
    try {
      var u = (await pool.query('SELECT stripe_customer_id FROM alert_users WHERE chat_id=$1', [req.chatId])).rows[0];
      if (!u || !u.stripe_customer_id) return res.status(400).json({ error: 'Geen abonnement' });
      var s = await ctx.stripe.billingPortal.sessions.create({ customer: u.stripe_customer_id, return_url: ctx.origin() + '/dashboard' });
      res.json({ url: s.url });
    } catch (e) {
      console.error('portal:', e.message);
      res.status(500).json({ error: 'Kon portal niet openen' });
    }
  }));

  // ---------- Publiek ----------
  // Echte, actuele advertenties voor de homepage (titel, prijs, foto, link naar de advertentie)
  router.get('/api/live-feed', function (req, res) {
    var c = ctx.livefeed.get();
    var stats = c.stats || {};
    var items = c.items.map(function (it) {
      var st = stats[it.query];
      return st ? Object.assign({}, it, { median: st.median }) : it;
    });
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ updatedAt: c.updatedAt, checked: c.checked, items: items });
  });

  // Bereikbaarheid per platform, gemeten in de laatste ronde van de live feed (elke 4 minuten)
  router.get('/api/status', function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.json({ platforms: ctx.livefeed.status ? ctx.livefeed.status() : {} });
  });

  // Founder plekken. left is 0 zolang FOUNDER_ENABLED niet op 1 staat.
  router.get('/api/founder', wrap(async function (req, res) {
    var left = await ctx.growth.founderLeft();
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ left: left, total: ctx.growth.FOUNDER_TOTAL });
  }));

  return router;
};
