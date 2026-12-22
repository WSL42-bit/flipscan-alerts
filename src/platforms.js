// De drie platforms, elk met een bewaker (zie scrapers/guard.js). De worker en de live feed halen hun
// scrapers hier, zodat ze samen één pauze en één daglimiet delen.
var createGuard = require('./scrapers/guard');

// eBay staat standaard 5.000 zoekverzoeken per dag toe. We blijven er bewust iets onder.
// Krijg je van eBay een hogere limiet, zet dan EBAY_DAILY_CALLS in Railway.
var EBAY_PER_DAY = Math.max(500, parseInt(process.env.EBAY_DAILY_CALLS, 10) || 4500);
var EBAY_FEED_PER_DAY = Math.min(360, Math.round(EBAY_PER_DAY * 0.08)); // de homepage krijgt een klein vast deel

var NAMES = { marktplaats: 'Marktplaats', vinted: 'Vinted', ebay: 'eBay' };
var DOWN_AFTER_MS = 30 * 60 * 1000;      // zo lang plat en de beheerder krijgt een bericht
var REMIND_AFTER_MS = 24 * 60 * 60 * 1000;

var guards = null;
function all() {
  if (!guards) {
    guards = {
      marktplaats: createGuard(NAMES.marktplaats, require('./scrapers/marktplaats')),
      vinted: createGuard(NAMES.vinted, require('./scrapers/vinted')),
      ebay: createGuard(NAMES.ebay, require('./scrapers/ebay'), {
        lanes: { worker: { perDay: EBAY_PER_DAY - EBAY_FEED_PER_DAY, perKey: true }, feed: { perDay: EBAY_FEED_PER_DAY } }
      })
    };
  }
  return guards;
}

// Scrapers voor één gebruiker ('worker' of 'feed'), pas aangemaakt als ze nodig zijn
function sources(lane) {
  var out = {};
  Object.keys(NAMES).forEach(function (p) {
    out[p] = { search: function (s) { return all()[p].lane(lane).search(s); } };
  });
  return out;
}

function status() {
  var out = {};
  Object.keys(NAMES).forEach(function (p) { out[p] = guards ? guards[p].state() : { ok: true, paused: false, calls: 0 }; });
  return out;
}

// Eén regel per platform voor /stats, alleen als er iets te melden is
function statsLines(st) {
  st = st || status();
  return Object.keys(NAMES).map(function (p) {
    var s = st[p];
    if (!s.ok) return '🚫 ' + NAMES[p] + ' ligt plat: ' + (s.error || 'onbekende fout') + (s.paused ? ' (pauze, we proberen het vanzelf opnieuw)' : '');
    if (s.everySec > 45) return '🐢 ' + NAMES[p] + ': elke zoekterm om de ' + (s.everySec >= 120 ? Math.round(s.everySec / 60) + ' min' : s.everySec + ' sec') + ' (daglimiet van eBay)';
    return null;
  }).filter(Boolean);
}

// Beheerder een bericht als een platform langer dan een half uur plat ligt, en als het weer werkt.
// store onthoudt of we al gewaarschuwd hebben, ook na een herstart: { get(key), set(key, value), del(key) }
async function watch(notify, store, st, now) {
  st = st || status();
  now = now || Date.now();
  var names = Object.keys(NAMES);
  for (var i = 0; i < names.length; i++) {
    var p = names[i], s = st[p], key = 'platform_down_' + p;
    var warned = await store.get(key);
    if (s.ok) {
      if (!warned) continue;
      // Na een herstart weten we pas of het werkt als er weer een verzoek is gelukt
      if (!s.lastOkAt) continue;
      await store.del(key);
      await notify('✅ <b>' + NAMES[p] + ' werkt weer.</b> Meldingen van ' + NAMES[p] + ' lopen weer.');
      continue;
    }
    if (now - Date.parse(s.downSince) < DOWN_AFTER_MS) continue;
    if (warned && now - Number(warned) < REMIND_AFTER_MS) continue;
    await store.set(key, String(now));
    await notify('⚠️ <b>' + NAMES[p] + ' ligt plat.</b>\nFout: ' + (s.error || 'onbekend') + '\nMeldingen van ' + NAMES[p] +
      ' staan stil. We proberen het elk half uur opnieuw en je hoort het als het weer werkt.');
  }
}

module.exports = {
  sources: sources, status: status, statsLines: statsLines, watch: watch,
  NAMES: NAMES, EBAY_PER_DAY: EBAY_PER_DAY, DOWN_AFTER_MS: DOWN_AFTER_MS
};
