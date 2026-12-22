// Live feed voor de website: echte, actuele advertenties (met hun eigen foto) van Marktplaats, Vinted en eBay.
// Wordt elke paar minuten ververst in de achtergrond, bezoekers krijgen altijd direct de cache.
var scrapers = {
  marktplaats: require('./scrapers/marktplaats'),
  vinted: require('./scrapers/vinted'),
  ebay: require('./scrapers/ebay')
};

// Populaire flip-categorieën. Per ronde pakken we er een paar, zodat de feed blijft wisselen.
// stats: true = één duidelijk product, dus een mediaan vraagprijs zegt iets. Bij merken en brede
// categorieën (kleding, lego, fietsen) lopen de prijzen te ver uiteen: daar tonen we geen 'onder gemiddeld'.
// exclude: dingen die wel in de prijsklasse vallen maar niet het product zelf zijn.
var QUERIES = [
  { query: 'iphone 13', min_price: 180, max_price: 650, stats: true, exclude: /\b(1[124567]|display|scherm|lcd|icloud|simlock)\b/i },
  { query: 'nike dunk', min_price: 30, max_price: 250 },
  { query: 'playstation 5', min_price: 200, max_price: 600, stats: true, exclude: /\b(games?|spel|spellen|spiele?|jeux?|gioc(o|hi)|juegos?|ps4|playstation 4|vr2?|psvr2?|(race)?stuur(wiel)?|lenkrad|wheel|volant|tv|monitor|fernseher|(race|game)?stoel|chair)\b/i },
  { query: 'airpods pro', min_price: 70, max_price: 250, stats: true, exclude: /\b(oordopjes|tips|links|rechts|left|right|case only|losse|los|single)\b/i },
  { query: 'nintendo switch', min_price: 100, max_price: 400, stats: true, exclude: /\b(games?|spel|spellen|spiele?|jeux?|gioc(o|hi)|juegos?|joy-?cons? only|lite)\b|switch 2\b/i },
  { query: 'lego star wars', min_price: 20, max_price: 400 },
  { query: 'macbook air', min_price: 300, max_price: 1400, stats: true, exclude: /\b(sleeve|tas|bag|toetsenbord|keyboard|scherm|display)\b/i },
  { query: 'steam deck', min_price: 200, max_price: 650, stats: true, exclude: /\b(games?|dock|docking)\b/i },
  { query: 'dyson', min_price: 60, max_price: 500, exclude: /\b(filter|accu|batterij|akku|opzetstuk|borstel|houder)\b/i },
  { query: 'stone island', min_price: 40, max_price: 400 },
  { query: 'ray-ban', min_price: 30, max_price: 200 },
  { query: 'gazelle fiets', min_price: 100, max_price: 900 },
  { query: 'canon eos', min_price: 100, max_price: 1200 }
];
var PER_ROUND = 4;
var REFRESH_MS = 4 * 60 * 1000;
var MAX_ITEMS = 36;
var STATS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

var cache = { items: [], updatedAt: null, checked: 0, stats: {} };
var round = 0;
var busy = false;

// Per platform bijhouden of de laatste ronde lukte. Zo zie je van buitenaf (/api/status) of een
// platform ons blokkeert, zonder in de logs te hoeven kijken.
var health = {};
function note(p, count, error) {
  var h = health[p] || (health[p] = { ok: null, at: null, items: 0, error: null, lastOkAt: null, failsInARow: 0 });
  h.at = new Date().toISOString();
  if (error) {
    h.ok = false; h.error = String(error).slice(0, 80); h.failsInARow++;
  } else {
    h.ok = true; h.items = count; h.error = null; h.lastOkAt = h.at; h.failsInARow = 0;
  }
}
function status() {
  var out = {};
  Object.keys(scrapers).forEach(function (p) {
    out[p] = Object.assign({ ok: null, at: null, items: 0, error: null, lastOkAt: null, failsInARow: 0 }, health[p]);
  });
  return out;
}

// Strenger dan de alerts: de homepage moet alleen kloppende, complete producten laten zien.
// Deze lijst geldt alleen hier, de meldingen van gebruikers worden er niet strenger van.
var JUNK = new RegExp('\\b(' + [
  // accessoires en onderdelen
  'hoes', 'hoesje', 'case', 'cover', 'screen ?protector', 'beschermglas', 'onderdelen', 'onderdeel', 'parts?', 'ersatzteile?', 'motherboard',
  'logic ?board', 'moederbord', 'kabel', 'lader', 'charger', 'sticker', 'skin', 'poster', 'sokken', 'veters', 'controller only', 'portal',
  // kapot of onvolledig
  'defect', 'defekt', 'kapot', 'kaputt', 'broken', 'bastler', 'for parts', 'pour pi[eè]ces', 'rotto', 'guasto', 'read', 'lees', 'icloud', 'gesperrt', 'locked', 'blocked', 'geblokkeerd',
  'alleen doos', 'lege doos', 'empty box', 'box only', 'doos only', 'nur ovp', 'nur karton', 'leerkarton',
  // geen product: digitaal, tegoed, accounts
  'coins?', 'm[uü]nzen', 'munten', 'points', 'punten', 'v-?bucks', 'account', 'konto', 'codes?', 'key', 'download', 'gift ?cards?', 'cadeaukaart', 'cadeaubon',
  'waardebon', 'voucher', 'guthaben', 'tegoed', 'abonnement', 'abo', 'membership', 'lidmaatschap', 'ps ?plus', 'game ?pass', 'ultimate team',
  // geen aanbod: gezocht, ruil, verhuur, reparatie
  'gezocht', 'gevraagd', 'wanted', 'suche', 'recherche', 'ruilen', 'ruil', 'te huur', 'verhuur', 'huren', 'mieten', 'reparatie', 'reparatur', 'repair', 'inkoop',
  // namaak
  'replica', 'fake', 'nep', 'namaak', 'kopie', 'clone', 'dummy'
].join('|') + ')\\b', 'i');
var EBAY_OK = { NL: 'Nederland', BE: 'België', DE: 'Duitsland' };

function esc(w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function matches(item, q) {
  var t = String(item.title || '');
  if (JUNK.test(t)) return false;
  var words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    var re = new RegExp('(^|[^a-z0-9])' + esc(w).replace('-', '[- ]?') + '($|[^a-z0-9])', 'i');
    if (!re.test(t)) return false;
  }
  if (q.exclude && q.exclude.test(t)) return false;
  if (item.price == null) return false;
  if (item.platform === 'ebay' && !EBAY_OK[item.location]) return false;
  return item.price >= q.min_price && item.price <= q.max_price;
}

function clean(it, q) {
  return {
    id: it.platform + ':' + it.id,
    title: String(it.title).slice(0, 90),
    price: it.price,
    url: it.url,
    image: it.image,
    location: it.platform === 'ebay' ? (EBAY_OK[it.location] || it.location) : (it.location || null),
    platform: it.platform,
    query: q.query
  };
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    var picked = [];
    for (var i = 0; i < PER_ROUND; i++) picked.push(QUERIES[(round * PER_ROUND + i) % QUERIES.length]);
    round++;
    var fresh = [];
    var checked = 0;
    var pricePool = {};
    var roundCount = {}, roundError = {};
    for (var j = 0; j < picked.length; j++) {
      var q = picked[j];
      for (var p in scrapers) {
        try {
          var items = await scrapers[p].search(q);
          checked += items.length;
          roundCount[p] = (roundCount[p] || 0) + items.length;
          // Prijzen van alle kloppende advertenties bewaren, voor een eerlijke 'gemiddelde vraagprijs' (alleen bij één duidelijk product)
          if (q.stats) items.forEach(function (it) { if (matches(it, q)) (pricePool[q.query] = pricePool[q.query] || []).push(it.price); });
          items
            .filter(function (it) { return it.image && /^https?:\/\//.test(it.image) && matches(it, q); })
            .filter(function (it) { return p !== 'marktplaats' || /^m/.test(it.id); }) // geen betaalde Admarkt advertenties
            .slice(0, 4)
            .forEach(function (it) { fresh.push(clean(it, q)); });
        } catch (e) {
          roundError[p] = e.message;
          console.error('[livefeed] ' + p + ' "' + q.query + '": ' + e.message);
        }
      }
    }
    // Eén geslaagde zoekterm is genoeg om te weten dat het platform bereikbaar is
    Object.keys(scrapers).forEach(function (pl) {
      if (roundCount[pl] != null) note(pl, roundCount[pl]);
      else if (roundError[pl]) note(pl, 0, roundError[pl]);
    });
    Object.keys(pricePool).forEach(function (k) {
      var arr = pricePool[k].slice().sort(function (a, b) { return a - b; });
      if (arr.length >= 8) cache.stats[k] = { median: arr[Math.floor(arr.length / 2)], n: arr.length, at: Date.now() };
    });
    // Een mediaan van gisteren zegt niks meer over vandaag
    Object.keys(cache.stats).forEach(function (k) { if (Date.now() - cache.stats[k].at > STATS_MAX_AGE_MS) delete cache.stats[k]; });
    if (fresh.length) {
      // Nieuwste ronde voorop, platforms afwisselen, aanvullen met vorige ronde
      var byP = { marktplaats: [], vinted: [], ebay: [] };
      fresh.forEach(function (it) { byP[it.platform].push(it); });
      var mixed = [];
      for (var k = 0; mixed.length < fresh.length; k++) {
        ['marktplaats', 'vinted', 'ebay'].forEach(function (pl) { if (byP[pl][k]) mixed.push(byP[pl][k]); });
      }
      var prevSeen = {};
      cache.items.forEach(function (it) { prevSeen[it.id] = it.seenAt; });
      mixed.forEach(function (it) { it.seenAt = prevSeen[it.id] || Date.now(); });
      var seen = {};
      cache.items = mixed.concat(cache.items).filter(function (it) {
        if (seen[it.id]) return false; seen[it.id] = 1; return true;
      }).slice(0, MAX_ITEMS);
      cache.updatedAt = new Date().toISOString();
      cache.checked = checked;
    }
  } finally {
    busy = false;
  }
}

function get() { return cache; }

function start() {
  setTimeout(refresh, 15 * 1000);
  setInterval(refresh, REFRESH_MS);
}

module.exports = { start: start, get: get, refresh: refresh, status: status, matches: matches, QUERIES: QUERIES, scrapers: scrapers };
