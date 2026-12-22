// Lokale preview van de site en het dashboard, zonder database, Stripe of Telegram.
//   node scripts/preview.js            daarna http://localhost:4010
//   /__preview?state=uit|geen|proef|actief|pauze|fout   wisselt de nep-gebruiker van het dashboard
//   /__preview?down=vinted,ebay   doet alsof die platforms eruit liggen (leeg = alles werkt)
// Advertenties komen van de echte site (PREVIEW_FEED=bestand.json gebruikt een lokale kopie).
var fs = require('fs');
var path = require('path');
var express = require('express');
var render = require('../src/render');
var config = require('../src/config');

render.setDev(true);
var app = express();
app.use(express.json());
app.use('/assets', express.static(path.join(render.PUB, 'assets')));
app.use('/img', express.static(path.join(render.PUB, 'img')));

var mode = process.env.PREVIEW_STATE || 'proef';
var nextId = 4;
var searches = [
  { id: 1, name: 'iPhones', query: 'iphone 13', terms: ['iphone 13', 'iphone 13 pro', 'iphone 14'], exclude: ['defect', 'icloud', 'hoesje'], platforms: ['marktplaats', 'vinted'], min_price: 150, max_price: 450, postcode: '3511AB', distance_km: 25, conditions: ['zgan'], delivery: null, fixed_only: false, quiet_from: 23, quiet_to: 7, active: true },
  { id: 2, name: null, query: 'nike dunk', terms: ['nike dunk'], exclude: [], platforms: ['vinted'], min_price: 30, max_price: 90, postcode: null, distance_km: null, conditions: [], delivery: null, fixed_only: false, quiet_from: null, quiet_to: null, active: true },
  { id: 3, name: 'PS5', query: 'playstation 5', terms: ['playstation 5', 'ps5'], exclude: ['game', 'controller'], platforms: ['marktplaats', 'ebay'], min_price: 200, max_price: 380, postcode: null, distance_km: null, conditions: [], delivery: 'verzenden', fixed_only: true, quiet_from: null, quiet_to: null, active: false }
];

// Bron van de deelafbeelding public/img/og.jpg, zie scripts/og.html
app.get('/__og', function (req, res) { res.sendFile(path.join(__dirname, 'og.html')); });
app.get('/__preview', function (req, res) {
  if (req.query.state) mode = String(req.query.state);
  if (req.query.down != null) down = String(req.query.down).split(',').filter(Boolean);
  res.redirect('/dashboard');
});
var down = [];
app.get('/api/status', function (req, res) {
  var out = {};
  ['marktplaats', 'vinted', 'ebay'].forEach(function (p) {
    out[p] = down.indexOf(p) === -1 ? { ok: true, paused: false } : { ok: false, paused: true, downSince: new Date(Date.now() - 3600000).toISOString(), error: 'HTTP 403' };
  });
  res.json({ platforms: out });
});

function me() {
  var pro = mode === 'proef' || mode === 'actief' || mode === 'pauze';
  return {
    user: { chat_id: 1, username: 'voorbeeld', first_name: 'Sam', tier: pro ? 'pro' : 'free', plan_interval: mode === 'actief' ? 'month' : (pro ? 'week' : null), paused: mode === 'pauze', stripe_customer_id: pro ? 'cus_preview' : null },
    tier: config.TIERS[pro ? 'pro' : 'free'], plans: config.PLANS, trialDays: config.TRIAL_DAYS,
    trialAvailable: !pro, hasBilling: pro, limits: { searches: 25, terms: 15, exclude: 20 }
  };
}
function guard(req, res, next) {
  if (mode === 'uit') return res.status(401).json({ error: 'Niet ingelogd' });
  if (mode === 'fout') return res.status(500).json({ error: 'Er ging iets mis' });
  next();
}
app.get('/api/me', guard, function (req, res) { res.json(me()); });
app.get('/api/searches', guard, function (req, res) { res.json(mode === 'geen' ? [] : searches); });
app.post('/api/searches', guard, function (req, res) {
  if (mode === 'geen') return res.status(403).json({ error: 'Start eerst je abonnement (2 dagen gratis) om meldingen te krijgen.' });
  var b = req.body || {};
  if (!b.terms || !b.terms.length) return res.status(400).json({ error: 'Vul minimaal één zoekterm in' });
  var s = Object.assign({ id: nextId++, active: true, query: b.terms[0] }, b, { min_price: +b.min_price || null, max_price: b.max_price === '' || b.max_price == null ? null : +b.max_price });
  searches.push(s);
  res.json(s);
});
app.patch('/api/searches/:id', guard, function (req, res) {
  var s = searches.filter(function (x) { return x.id === +req.params.id; })[0];
  if (!s) return res.status(404).json({ error: 'Niet gevonden' });
  var b = req.body || {};
  if (typeof b.active === 'boolean' && Object.keys(b).length === 1) s.active = b.active;
  else Object.assign(s, b, { min_price: +b.min_price || null, max_price: b.max_price === '' || b.max_price == null ? null : +b.max_price, query: (b.terms || [s.query])[0] });
  res.json({ ok: true });
});
app.delete('/api/searches/:id', guard, function (req, res) {
  searches = searches.filter(function (x) { return x.id !== +req.params.id; });
  res.json({ ok: true });
});
app.post('/api/pause', guard, function (req, res) { mode = req.body.paused ? 'pauze' : 'actief'; res.json({ ok: true }); });
app.post('/api/checkout', guard, function (req, res) { mode = 'proef'; res.json({ url: '/dashboard?upgraded=1' }); });
app.post('/api/portal', guard, function (req, res) { res.json({ url: '/dashboard' }); });
app.post('/logout', function (req, res) { mode = 'uit'; res.json({ ok: true }); });
app.get('/api/founder', function (req, res) { res.json({ left: 0, total: 100 }); });

// Echte advertenties: eerst een lokale kopie, anders de live site, anders leeg (de site verbergt de blokken dan zelf)
var feed = null, feedAt = 0;
app.get('/api/live-feed', async function (req, res) {
  if (feed && Date.now() - feedAt < 120000) return res.json(feed);
  try {
    if (process.env.PREVIEW_FEED) feed = JSON.parse(fs.readFileSync(process.env.PREVIEW_FEED, 'utf8'));
    else feed = await (await fetch('https://flipscanalerts.nl/api/live-feed', { signal: AbortSignal.timeout(8000) })).json();
    feed.updatedAt = new Date(Date.now() - 90000).toISOString();
    feedAt = Date.now();
  } catch (e) { feed = feed || { updatedAt: null, checked: 0, items: [] }; }
  res.json(feed);
});

render.PAGES.forEach(function (p) {
  if (p.url !== '/404') app.get(p.url, function (req, res) { res.type('html').send(render.renderPage(p)); });
});
app.get('/dashboard', function (req, res) { res.type('html').send(render.renderDashboard()); });
app.use(function (req, res) { res.status(404).type('html').send(render.render404()); });

var port = process.env.PORT || 4010;
app.listen(port, function () { console.log('Preview op http://localhost:' + port + ' (dashboard: /__preview?state=proef)'); });
