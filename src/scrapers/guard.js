// Bewaker om een scraper. Twee taken:
// 1. Pauze: blokkeert een platform ons (403, 429, geen token), dan stoppen we met vragen en proberen we het
//    steeds iets later opnieuw. Blijven doorvragen maakt een blokkade alleen maar langer.
// 2. Budget: een platform met een daglimiet (eBay) krijgt zijn verzoeken verdeeld over de dag en eerlijk
//    over alle zoektermen, zodat de limiet niet halverwege de dag op is.
var FAILS_TO_PAUSE = 4;              // zoveel fouten op rij en we pauzeren
var PAUSE_MIN_MS = 60 * 1000;        // eerste pauze (een hapering kost zo hooguit een minuut), daarna steeds het dubbele
var PAUSE_MAX_MS = 30 * 60 * 1000;
var KEY_TTL_MS = 15 * 60 * 1000;     // zo lang telt een zoekterm mee nadat hij voor het laatst is gevraagd
var DAY_MS = 24 * 60 * 60 * 1000;

// Overgeslagen is geen storing: de aanroeper telt het niet als fout en logt het niet
function skip(message, extra) {
  var e = new Error(message);
  e.skipped = true;
  return Object.assign(e, extra);
}

function keyOf(s) {
  return JSON.stringify([String(s.query || '').toLowerCase().trim(), s.min_price || 0, s.max_price || 0,
    s.postcode || '', s.distance_km || 0, (s.conditions || []).slice().sort(), !!s.fixed_only]);
}

// Een fout die aan deze ene zoekvraag ligt (bijvoorbeeld een vreemde term) zegt niets over het platform
function aboutThePlatform(e) {
  var m = /HTTP (\d{3})/.exec(String(e && e.message));
  return !(m && ['400', '404', '422'].indexOf(m[1]) !== -1);
}

// opts.lanes: { naam: { perDay: verzoeken per dag, perKey: true = eerlijk verdelen over zoektermen } }
// opts.now: klok, alleen voor tests
function createGuard(name, scraper, opts) {
  opts = opts || {};
  var now = opts.now || Date.now;
  var st = { fails: 0, pauses: 0, pausedUntil: 0, probing: false, downSince: 0, lastError: null, lastOkAt: 0, calls: 0, skipped: 0 };
  var lanes = {};
  Object.keys(opts.lanes || {}).forEach(function (l) {
    lanes[l] = { gapMs: DAY_MS / opts.lanes[l].perDay, perKey: !!opts.lanes[l].perKey, last: 0, keys: {} };
  });

  function activeKeys(lane, t) {
    Object.keys(lane.keys).forEach(function (k) { if (t - lane.keys[k].asked > KEY_TTL_MS) delete lane.keys[k]; });
    return Object.keys(lane.keys).length;
  }

  // Mag dit verzoek nu? Zonder limiet altijd. Met limiet: genoeg tijd sinds het vorige verzoek.
  // perKey: elke zoekterm mag eens per (aantal termen x tussentijd), zo krijgt iedereen even vaak een beurt.
  function inBudget(lane, s, t) {
    if (!lane) return true;
    if (!lane.perKey) {
      if (t - lane.last < lane.gapMs) return false;
      lane.last = t;
      return true;
    }
    var key = keyOf(s);
    var k = lane.keys[key] || (lane.keys[key] = { asked: t, called: 0 });
    k.asked = t;
    if (k.called && t - k.called < activeKeys(lane, t) * lane.gapMs) return false;
    k.called = t;
    return true;
  }

  function succeeded() {
    st.fails = 0; st.pauses = 0; st.pausedUntil = 0; st.probing = false;
    st.downSince = 0; st.lastError = null; st.lastOkAt = now();
  }
  function failed(e) {
    st.probing = false;
    if (!aboutThePlatform(e)) return;
    st.fails++;
    st.lastError = String(e && e.message ? e.message : e).slice(0, 80);
    if (!st.downSince) st.downSince = now();
    if (st.fails >= FAILS_TO_PAUSE) {
      st.pauses++;
      st.pausedUntil = now() + Math.min(PAUSE_MAX_MS, PAUSE_MIN_MS * Math.pow(2, st.pauses - 1));
    }
  }

  async function search(s, laneName) {
    var t = now();
    if (st.pausedUntil > t) { st.skipped++; throw skip(name + ' staat op pauze', { paused: true }); }
    // Pauze voorbij: eerst één proefverzoek, de rest wacht op de uitslag
    var probe = st.pausedUntil > 0;
    if (probe && st.probing) { st.skipped++; throw skip(name + ' wordt getest', { paused: true }); }
    if (!inBudget(lanes[laneName], s, t)) { st.skipped++; throw skip(name + ': nog niet aan de beurt', { budget: true }); }
    if (probe) st.probing = true;
    st.calls++;
    try {
      var items = await scraper.search(s);
      succeeded();
      return items;
    } catch (e) {
      failed(e);
      throw e;
    }
  }

  function state() {
    var t = now();
    var out = {
      ok: !st.downSince,
      paused: st.pausedUntil > t,
      pausedUntil: st.pausedUntil > t ? new Date(st.pausedUntil).toISOString() : null,
      downSince: st.downSince ? new Date(st.downSince).toISOString() : null,
      error: st.lastError,
      lastOkAt: st.lastOkAt ? new Date(st.lastOkAt).toISOString() : null,
      calls: st.calls,
      skipped: st.skipped
    };
    // Bij een daglimiet: hoe vaak komt één zoekterm nu aan de beurt
    Object.keys(lanes).forEach(function (l) {
      if (lanes[l].perKey) out.everySec = Math.round(Math.max(1, activeKeys(lanes[l], t)) * lanes[l].gapMs / 1000);
    });
    return out;
  }

  return {
    search: search,
    state: state,
    lane: function (laneName) { return { search: function (s) { return search(s, laneName); } }; }
  };
}

module.exports = createGuard;
module.exports.keyOf = keyOf;
module.exports.FAILS_TO_PAUSE = FAILS_TO_PAUSE;
module.exports.PAUSE_MIN_MS = PAUSE_MIN_MS;
module.exports.PAUSE_MAX_MS = PAUSE_MAX_MS;
