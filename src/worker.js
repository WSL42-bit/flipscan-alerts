// Checkt zoekopdrachten en levert meldingen af.
// Elke nieuwe advertentie komt eerst als 'pending' (met de hele advertentie in payload) in alert_seen
// en gaat pas van de wachtrij af als Telegram de melding heeft geaccepteerd. Zo raakt er niets kwijt
// als er meer dan 8 tegelijk zijn, als Telegram even niet wil of als de server herstart.
var config = require('./config');
var matching = require('./matching');
var searches = require('./searches');
var createMetrics = require('./metrics');

var MAX_PER_RUN = 8;            // meldingen per zoekopdracht per ronde, de rest blijft in de wachtrij
var CONCURRENCY = 3;            // zoekopdrachten tegelijk
var MAX_ATTEMPTS = 6;           // daarna geven we een melding op
var PENDING_TTL_MIN = 60;       // een melding van een uur oud is geen nieuws meer
var LEASE_SEC = 120;            // zo lang is een melding 'in behandeling' voor hij opnieuw mag
var STALE_MS = 15 * 60 * 1000;  // langer niet gecheckt: alleen melden wat aantoonbaar net geplaatst is
var TICK_MS = 15 * 1000;

// Meer zoektermen = meer verzoeken, dus iets ruimer interval: 1 tot 5 termen 30 sec, 6 tot 10 60 sec, 11 tot 15 90 sec
var INTERVAL_FACTOR_SQL = '(CASE WHEN COALESCE(cardinality(s.terms), 1) > 10 THEN 3 WHEN COALESCE(cardinality(s.terms), 1) > 5 THEN 2 ELSE 1 END)';
var DUE_SQL = 'SELECT s.id FROM alert_searches s JOIN alert_users u ON u.chat_id = s.chat_id ' +
  "WHERE s.active = TRUE AND u.paused = FALSE AND u.tier = 'pro' AND (s.last_checked_at IS NULL OR s.last_checked_at < NOW() - INTERVAL '1 second' * " +
  config.TIERS.pro.intervalSec + ' * ' + INTERVAL_FACTOR_SQL + ') ORDER BY s.last_checked_at NULLS FIRST LIMIT 50';
var DROP_SQL = 'UPDATE alert_seen SET pending = FALSE, payload = NULL WHERE ';
var EXPIRED_SQL = "pending AND (created_at < NOW() - INTERVAL '" + PENDING_TTL_MIN + " minutes' OR attempts >= " + MAX_ATTEMPTS + ')';

function time(v) { return v ? new Date(v).getTime() : 0; }

// Voert taken uit met een maximum aantal tegelijk. Een fout in één taak stopt de rest niet.
async function runPool(items, limit, fn) {
  var next = 0;
  async function lane() {
    while (next < items.length) {
      var item = items[next++];
      try { await fn(item); } catch (e) { console.error('[worker] ' + e.message); }
    }
  }
  var lanes = [];
  for (var i = 0; i < Math.min(limit, items.length); i++) lanes.push(lane());
  await Promise.all(lanes);
}

// pool: pg pool. telegram: { sendListing, sendMessage }. sources: { platform: { search(zoekopdracht) } }
function createWorker(pool, telegram, sources) {
  var metrics = createMetrics();
  var busy = Object.create(null);
  var running = false;
  var timers = [];

  // Zelfde verzoek (platform, term, filters) binnen één ronde maar één keer ophalen
  function fetchOnce(platform, st, cache) {
    if (!cache) return sources[platform].search(st);
    var key = JSON.stringify([platform, String(st.query).toLowerCase().trim(), st.min_price || 0, st.max_price || 0,
      st.postcode || '', st.distance_km || 0, (st.conditions || []).slice().sort(), !!st.fixed_only]);
    if (!cache[key]) cache[key] = Promise.resolve().then(function () { return sources[platform].search(st); });
    return cache[key];
  }

  // Elke zoekterm per platform ophalen. ok = alle termen gelukt (alleen dan mag het een baseline worden).
  async function scrape(s, cache) {
    var terms = s.terms && s.terms.length ? s.terms : [s.query];
    var allowed = (config.TIERS[s.tier] || config.TIERS.free).platforms;
    var platforms = s.platforms.filter(function (p) { return allowed.indexOf(p) !== -1 && sources[p]; });
    var found = {};
    await Promise.all(platforms.map(async function (p) {
      var res = { ok: true, items: [] };
      var dup = Object.create(null);
      for (var i = 0; i < terms.length; i++) {
        var st = Object.assign({}, s, { query: terms[i] });
        try {
          (await fetchOnce(p, st, cache)).forEach(function (it) {
            if (!it || it.id == null || dup[it.id] || !matching.matches(it, st)) return;
            dup[it.id] = true;
            res.items.push(it);
          });
        } catch (e) {
          res.ok = false;
          // Overgeslagen (platform op pauze of nog niet aan de beurt) is geen storing: volgende ronde opnieuw
          if (e.skipped) continue;
          metrics.scrapeError(p);
          console.error('[' + p + '] ' + terms[i] + ': ' + e.message);
        }
      }
      found[p] = res;
    }));
    return { platforms: platforms, found: found, terms: terms };
  }

  function insertSeen(client, searchId, platform, rows) {
    if (!rows.length) return null;
    return client.query(
      'INSERT INTO alert_seen (search_id, platform, item_id, pending, payload) ' +
      'SELECT $1::int, $2::text, t.item_id, t.pending, t.payload::jsonb ' +
      'FROM unnest($3::text[], $4::boolean[], $5::text[]) AS t(item_id, pending, payload) ON CONFLICT DO NOTHING',
      [searchId, platform, rows.map(function (r) { return r.id; }), rows.map(function (r) { return r.pending; }), rows.map(function (r) { return r.payload; })]);
  }

  // Resultaten vastleggen in één transactie. Geeft null terug als de zoekopdracht tussendoor is gewijzigd.
  async function store(s, sc, started) {
    var client = await pool.connect();
    try {
      await client.query('BEGIN');
      var cur = (await client.query('SELECT * FROM alert_searches WHERE id = $1 FOR UPDATE', [s.id])).rows[0];
      // Gewijzigd, verwijderd of al door een andere worker gedaan sinds we begonnen: niets opslaan, volgende ronde opnieuw
      if (!cur || searches.filterKey(cur) !== searches.filterKey(s) || time(cur.last_checked_at) !== time(s.last_checked_at)) {
        await client.query('ROLLBACK');
        return null;
      }
      var known = (await client.query('SELECT platform FROM alert_platform_state WHERE search_id = $1', [s.id])).rows.map(function (r) { return r.platform; });
      var quiet = matching.quiet(s);
      var stale = !!s.last_checked_at && started - time(s.last_checked_at) > STALE_MS;
      var out = { queued: 0, baselined: 0, confirm: false };
      for (var i = 0; i < sc.platforms.length; i++) {
        var p = sc.platforms[i], r = sc.found[p];
        if (known.indexOf(p) === -1) {
          // Eerste keer voor dit platform: stil opslaan wat er al staat. Een mislukte scrape is geen baseline.
          if (!r.ok) continue;
          await insertSeen(client, s.id, p, r.items.map(function (it) { return { id: String(it.id), pending: false, payload: null }; }));
          await client.query('INSERT INTO alert_platform_state (search_id, platform) VALUES ($1, $2) ON CONFLICT DO NOTHING', [s.id, p]);
          out.baselined++;
          continue;
        }
        if (!r.items.length) continue;
        var ids = r.items.map(function (it) { return String(it.id); });
        var have = Object.create(null);
        (await client.query('SELECT item_id FROM alert_seen WHERE search_id = $1 AND platform = $2 AND item_id = ANY($3)', [s.id, p, ids]))
          .rows.forEach(function (x) { have[x.item_id] = true; });
        var rows = r.items.filter(function (it) { return !have[String(it.id)]; }).map(function (it) {
          // Stille uren: wel bijhouden, niet melden en ook niet achteraf sturen
          var alert = !quiet && matching.isRecent(it, started, stale);
          return { id: String(it.id), pending: alert, payload: alert ? JSON.stringify(Object.assign({}, it, { platform: p })) : null };
        });
        out.queued += rows.filter(function (x) { return x.pending; }).length;
        await insertSeen(client, s.id, p, rows);
        // Staat een advertentie er na dagen nog, dan blijft hij 'gezien' (anders maakt opruimen hem weer nieuw)
        await client.query("UPDATE alert_seen SET created_at = NOW() WHERE search_id = $1 AND platform = $2 AND item_id = ANY($3) AND NOT pending AND created_at < NOW() - INTERVAL '3 days'", [s.id, p, ids]);
      }
      await client.query('UPDATE alert_searches SET last_checked_at = NOW() WHERE id = $1', [s.id]);
      if (!cur.seeded && (out.baselined || known.length)) {
        await client.query('UPDATE alert_searches SET seeded = TRUE WHERE id = $1', [s.id]);
        out.confirm = true; // bevestiging precies één keer, direct na de eerste gelukte check
      }
      await client.query('COMMIT');
      return out;
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (x) { /* verbinding al weg */ }
      throw e;
    } finally {
      client.release();
    }
  }

  async function checkSearch(ref, cache) {
    var id = ref.id;
    if (busy['c' + id]) return null;
    busy['c' + id] = true;
    var started = Date.now();
    try {
      var s = (await pool.query('SELECT s.*, u.tier, u.paused FROM alert_searches s JOIN alert_users u ON u.chat_id = s.chat_id WHERE s.id = $1', [id])).rows[0];
      if (!s || !s.active || s.paused || s.tier !== 'pro') return null;
      var sc = await scrape(s, cache);
      var out = await store(s, sc, started);
      if (!out) return null;
      metrics.check({ ms: Date.now() - started, gapSec: s.last_checked_at ? (started - time(s.last_checked_at)) / 1000 : null });
      if (out.queued) console.log('[check] "' + (s.name || s.query) + '" nieuw: ' + out.queued);
      if (out.confirm && telegram.sendMessage) {
        try {
          await telegram.sendMessage(s.chat_id, '✅ Zoekopdracht <b>' + esc(s.name || s.query) + '</b> staat aan' +
            (sc.terms.length > 1 ? ' (' + sc.terms.length + ' zoektermen)' : '') + '. Je krijgt vanaf nu alleen nieuwe advertenties.');
        } catch (e) { console.error('[worker] bevestiging: ' + e.message); }
      }
      out.sent = await deliver(id);
      return out;
    } finally {
      delete busy['c' + id];
    }
  }

  // Wachtrij van één zoekopdracht afleveren, maximaal MAX_PER_RUN per keer. Geeft het aantal verstuurde meldingen terug.
  async function deliver(id) {
    if (busy['d' + id]) return 0;
    busy['d' + id] = true;
    try {
      var s = (await pool.query('SELECT s.id, s.chat_id, s.name, s.query, s.active, s.quiet_from, s.quiet_to, u.tier, u.paused ' +
        'FROM alert_searches s JOIN alert_users u ON u.chat_id = s.chat_id WHERE s.id = $1', [id])).rows[0];
      if (!s) return 0;
      await pool.query(DROP_SQL + 'search_id = $1 AND ' + EXPIRED_SQL, [id]);
      // Gepauzeerd of geen abonnement: niet afleveren. De wachtrij verloopt vanzelf na een uur.
      if (!s.active || s.paused || s.tier !== 'pro') return 0;
      if (matching.quiet(s)) { await pool.query(DROP_SQL + 'search_id = $1 AND pending', [id]); return 0; }
      // Claim: zet retry_at vooruit, zodat een tweede worker (bijvoorbeeld tijdens een deploy) dezelfde melding niet ook stuurt
      var claimed = (await pool.query(
        'UPDATE alert_seen a SET retry_at = NOW() + make_interval(secs => $3) FROM (' +
        'SELECT platform, item_id FROM alert_seen WHERE search_id = $1 AND pending AND retry_at <= NOW() ' +
        'ORDER BY created_at DESC, length(item_id) DESC, item_id DESC LIMIT $2 FOR UPDATE SKIP LOCKED) c ' +
        'WHERE a.search_id = $1 AND a.platform = c.platform AND a.item_id = c.item_id ' +
        'RETURNING a.platform, a.item_id, a.payload, a.attempts, a.created_at', [id, MAX_PER_RUN, LEASE_SEC])).rows;
      // Nieuwste eerst: daar telt snelheid het meest
      claimed.sort(function (a, b) { return time(b.created_at) - time(a.created_at) || b.item_id.length - a.item_id.length || (a.item_id < b.item_id ? 1 : -1); });
      var sent = 0;
      var one = 'search_id = $1 AND platform = $2 AND item_id = $3';
      for (var i = 0; i < claimed.length; i++) {
        var row = claimed[i], key = [id, row.platform, row.item_id];
        var r = null;
        if (row.payload) {
          try { r = await telegram.sendListing(s.chat_id, row.payload, s.name || s.query); } catch (e) { r = { ok: false, description: e.message }; }
        }
        if (!row.payload || (r && r.ok)) {
          await pool.query(DROP_SQL + one, key);
          if (row.payload) {
            sent++;
            metrics.sent({ queueSec: (Date.now() - time(row.created_at)) / 1000, ageSec: row.payload.createdAt > 0 ? (Date.now() - row.payload.createdAt) / 1000 : null });
          }
          continue;
        }
        metrics.sendFailed();
        var code = r && r.error_code;
        if (code === 403) {
          // Bot geblokkeerd of chat weg: niet blijven proberen, wachtrij van deze zoekopdracht leeg
          await pool.query(DROP_SQL + 'search_id = $1 AND pending', [id]);
          console.error('[worker] chat ' + s.chat_id + ' niet bereikbaar (403), wachtrij geleegd');
          break;
        }
        if (code === 400) { await pool.query(DROP_SQL + one, key); continue; } // Telegram weigert deze melding definitief
        // Tijdelijk (429, storing, timeout): bewaren en later opnieuw, met de wachttijd die Telegram vraagt
        var wait = r && r.parameters && r.parameters.retry_after > 0 ? r.parameters.retry_after + 1 : Math.min(900, 30 * Math.pow(2, row.attempts));
        await pool.query('UPDATE alert_seen SET attempts = attempts + 1, retry_at = NOW() + make_interval(secs => $4) WHERE ' + one, key.concat([wait]));
        // De rest van deze ronde zou ook mislukken: teruggeven zonder dat het als poging telt
        for (var j = i + 1; j < claimed.length; j++) {
          await pool.query('UPDATE alert_seen SET retry_at = NOW() + make_interval(secs => $4) WHERE ' + one, [id, claimed[j].platform, claimed[j].item_id, wait]);
        }
        break;
      }
      return sent;
    } finally {
      delete busy['d' + id];
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    var t0 = Date.now(), due = [], waiting = [];
    try {
      await pool.query(DROP_SQL + EXPIRED_SQL);
      due = (await pool.query(DUE_SQL)).rows;
      var cache = {};
      await runPool(due, CONCURRENCY, function (row) { return checkSearch(row, cache); });
      // Meldingen die nog in de wachtrij staan (meer dan 8 tegelijk, of eerder mislukt) ook tussen de checks door afleveren
      // (niet voor wat net al aan de beurt was: maximaal 8 per keer naar dezelfde chat)
      var justChecked = {};
      due.forEach(function (row) { justChecked[row.id] = true; });
      waiting = (await pool.query('SELECT DISTINCT search_id AS id FROM alert_seen WHERE pending AND retry_at <= NOW() LIMIT 100')).rows
        .filter(function (row) { return !justChecked[row.id]; });
      await runPool(waiting, CONCURRENCY, function (row) { return deliver(row.id); });
    } catch (e) {
      console.error('tick fout:', e.message);
    } finally {
      metrics.tick({ due: due.length, waiting: waiting.length, ms: Date.now() - t0 });
      running = false;
    }
  }

  function start() {
    if (timers.length) return;
    timers.push(setInterval(tick, TICK_MS));
    // Eerste check iets later: Railway's interne DNS is bij opstarten soms nog niet klaar
    timers.push(setTimeout(tick, 10 * 1000));
  }
  function stop() { timers.forEach(function (t) { clearInterval(t); clearTimeout(t); }); timers = []; }

  return { checkSearch: checkSearch, deliver: deliver, tick: tick, start: start, stop: stop, metrics: metrics.summary };
}

function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// De echte worker (database, Telegram en scrapers) maken we pas aan als hij nodig is,
// zodat tests dit bestand kunnen laden zonder dat er iets start.
var live = null;
function instance() {
  if (!live) {
    live = createWorker(require('./db').pool, require('./telegram'), require('./platforms').sources('worker'));
  }
  return live;
}

module.exports = {
  createWorker: createWorker,
  matches: matching.matches,
  start: function () { return instance().start(); },
  stop: function () { if (live) live.stop(); },
  tick: function () { return instance().tick(); },
  metrics: function () { return instance().metrics(); }
};
