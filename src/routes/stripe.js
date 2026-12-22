// Stripe webhook. Regels:
// 1. Elk event wordt precies één keer verwerkt (tabel stripe_events), ook als Stripe het dubbel aflevert.
// 2. Event vastleggen en de gebruiker bijwerken gebeurt in één transactie. Lukt iets niet, dan wordt alles
//    teruggedraaid en krijgt Stripe een 500, zodat het event later opnieuw komt.
// 3. De status komt altijd vers van Stripe, niet uit het event. Events kunnen in de verkeerde volgorde aankomen.
// 4. Het Telegram bericht gaat pas weg na de commit en mag mislukken zonder dat de betaling stuk gaat.
// Bedrijfsregel: pro bij status active of trialing, in alle andere gevallen free.
var express = require('express');
var util = require('./util');

var CHAT_ID = /^[1-9][0-9]{0,18}$/;

function isActive(sub) { return sub.status === 'active' || sub.status === 'trialing'; }
function idOf(v) { return v && typeof v === 'object' ? v.id : v; }

function planOf(ctx, sub, fallback) {
  var price = sub.items && sub.items.data && sub.items.data[0] ? sub.items.data[0].price : null;
  var interval = price && price.recurring ? price.recurring.interval : null;
  if (interval === 'month' || interval === 'week') return interval;
  if (price && price.id === ctx.env.STRIPE_PRICE_MONTHLY) return 'month';
  if (price && price.id === ctx.env.STRIPE_PRICE_WEEKLY) return 'week';
  return fallback === 'month' ? 'month' : 'week';
}

// Het abonnement zoals het nu bij Stripe staat
async function currentSubscription(stripe, event) {
  var o = event.data.object;
  var id = idOf(event.type === 'checkout.session.completed' ? o.subscription : o.id);
  if (!id) return null;
  try {
    return await stripe.subscriptions.retrieve(id);
  } catch (e) {
    // Bestaat niet (meer) bij Stripe: dan is wat het event zelf zegt het beste dat we hebben
    if (e && e.code === 'resource_missing' && event.type !== 'checkout.session.completed') return o;
    throw e;
  }
}

async function apply(ctx, client, chatId, sub, fallbackInterval) {
  var active = isActive(sub);
  await client.query(
    'UPDATE alert_users SET tier=$1, plan_interval=$2, stripe_customer_id=COALESCE($3, stripe_customer_id), stripe_subscription_id=$4, sub_status=$5::text, ' +
    "paid_since = CASE WHEN $5::text = 'active' AND paid_since IS NULL THEN NOW() ELSE paid_since END WHERE chat_id=$6",
    [active ? 'pro' : 'free', active ? planOf(ctx, sub, fallbackInterval) : null, idOf(sub.customer) || null, sub.id, sub.status, chatId]);
  return active;
}

async function onCheckout(ctx, client, event, sub, messages) {
  var o = event.data.object;
  var chatId = String(o.client_reference_id || '');
  if (!sub || !CHAT_ID.test(chatId)) return;
  var user = (await client.query('SELECT chat_id FROM alert_users WHERE chat_id=$1 FOR UPDATE', [chatId])).rows[0];
  if (!user) return;
  var interval = o.metadata && o.metadata.interval;
  if (!(await apply(ctx, client, chatId, sub, interval))) return; // al gestopt voordat dit event aankwam
  // Zoekopdrachten weer aan, tot het maximum van het abonnement
  await client.query(
    'UPDATE alert_searches SET active=TRUE WHERE chat_id=$1 AND id IN (SELECT id FROM alert_searches WHERE chat_id=$1 ORDER BY active DESC, created_at, id LIMIT $2)',
    [chatId, ctx.config.LIMITS.searches]);
  messages.push({
    chatId: chatId,
    text: '🎉 Je abonnement is actief' + (o.metadata && o.metadata.trial === '1' ? ' (eerste ' + ctx.config.TRIAL_DAYS + ' dagen gratis)' : '') +
      '. Stel nu je zoekopdrachten in, je kan er ' + ctx.config.LIMITS.searches + ' maken.' +
      (planOf(ctx, sub, interval) === 'week' ? '\n\n💡 Tip: per week betaal je omgerekend €21,62 per maand. Met het maandabonnement is dat €14,99, je bespaart €6,63 per maand. Wisselen kan met één klik in je dashboard.' : '')
  });
}

async function onSubscription(ctx, client, event, sub, messages) {
  var customer = idOf(sub.customer);
  // Eerst op abonnement, dan op klant. Kennen we die nog niet (checkout event komt later), dan staat de gebruiker in de metadata.
  var user = (await client.query(
    'SELECT chat_id, tier, stripe_subscription_id FROM alert_users WHERE stripe_subscription_id=$1 OR stripe_customer_id=$2 ' +
    'ORDER BY (stripe_subscription_id IS NOT DISTINCT FROM $1) DESC LIMIT 1 FOR UPDATE', [sub.id, customer || ''])).rows[0];
  var meta = sub.metadata && sub.metadata.chat_id ? String(sub.metadata.chat_id) : '';
  if (!user && CHAT_ID.test(meta)) {
    user = (await client.query('SELECT chat_id, tier, stripe_subscription_id FROM alert_users WHERE chat_id=$1 FOR UPDATE', [meta])).rows[0];
  }
  if (!user) { console.error('[stripe] geen gebruiker bij abonnement ' + sub.id); return; }
  var active = isActive(sub);
  // Een oud, gestopt abonnement mag een lopend nieuw abonnement niet uitzetten
  if (!active && user.stripe_subscription_id && user.stripe_subscription_id !== sub.id) return;
  await apply(ctx, client, user.chat_id, sub, null);
  if (!active && user.tier === 'pro') {
    messages.push({ chatId: user.chat_id, text: 'Je abonnement is gestopt, meldingen staan uit. Je zoekopdrachten blijven bewaard.' });
  }
}

var HANDLERS = {
  'checkout.session.completed': onCheckout,
  'customer.subscription.created': onSubscription,
  'customer.subscription.updated': onSubscription,
  'customer.subscription.deleted': onSubscription
};

// Verwerkt één event. Geeft { duplicate, messages } terug, of gooit een fout (dan is er niets opgeslagen).
async function processEvent(ctx, event) {
  var handler = HANDLERS[event.type];
  if ((await ctx.pool.query('SELECT 1 FROM stripe_events WHERE id=$1', [event.id])).rows.length) return { duplicate: true, messages: [] };
  // Stripe raadplegen vóór de transactie, zodat de databaserij niet op een netwerkverzoek wacht
  var sub = handler ? await currentSubscription(ctx.stripe, event) : null;
  var messages = [];
  var client = await ctx.pool.connect();
  try {
    await client.query('BEGIN');
    var first = await client.query('INSERT INTO stripe_events (id, type) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING id', [event.id, event.type]);
    if (!first.rowCount) { await client.query('ROLLBACK'); return { duplicate: true, messages: [] }; }
    if (handler) await handler(ctx, client, event, sub, messages);
    await client.query('COMMIT');
    return { duplicate: false, messages: messages };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (x) { /* verbinding al weg */ }
    throw e;
  } finally {
    client.release();
  }
}

function router(ctx) {
  var r = express.Router();
  // Stripe heeft de ruwe body nodig om de handtekening te controleren, dus dit staat vóór express.json()
  r.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), util.wrap(async function (req, res) {
    var secret = ctx.env.STRIPE_WEBHOOK_SECRET;
    if (!ctx.stripe || !secret) return res.status(503).json({ error: 'Betalingen nog niet ingesteld' });
    var event;
    try {
      event = ctx.stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
    } catch (e) {
      return res.status(400).send('Webhook fout: ' + e.message);
    }
    var result;
    try {
      result = await processEvent(ctx, event);
    } catch (e) {
      console.error('Stripe webhook verwerking (' + event.type + ' ' + event.id + '):', e.message);
      return res.status(500).json({ error: 'Verwerking mislukt, probeer opnieuw' });
    }
    // Eerst Stripe antwoorden, dan pas het bericht: een trage Telegram mag geen nieuwe aflevering van het event uitlokken
    res.json({ received: true });
    for (var i = 0; i < result.messages.length; i++) {
      var m = result.messages[i];
      try { await ctx.telegram.sendMessage(m.chatId, m.text, util.loginButton(ctx.auth, m.chatId)); }
      catch (e) { console.error('[stripe] bericht naar ' + m.chatId + ':', e.message); }
    }
  }));
  return r;
}

module.exports = router;
module.exports.processEvent = processEvent;
