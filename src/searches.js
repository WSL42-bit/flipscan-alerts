// De enige plek waar zoekopdrachten worden gecontroleerd en gewijzigd.
// cleanSearch maakt invoer van het dashboard veilig, mutate schrijft binnen één transactie.
var config = require('./config');

var DISTANCES = [3, 5, 10, 15, 25, 50, 75];
var CONDITIONS = ['nieuw', 'zgan', 'gebruikt'];
var DELIVERY = ['ophalen', 'verzenden'];
var MAX_ID = 2147483647;

function text(v, maxLen) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

// Lijst van korte teksten opschonen: trim, kleine letters waar nodig, dubbele eruit, max aantal
function cleanList(v, maxItems, maxLen, lower) {
  var arr = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []);
  var out = [];
  var seen = Object.create(null);
  arr.forEach(function (x) {
    var t = text(x, maxLen);
    if (lower) t = t.toLowerCase();
    var key = t.toLowerCase();
    if (t.length >= 2 && !seen[key]) { seen[key] = true; out.push(t); }
  });
  return out.slice(0, maxItems);
}

// Alleen hele bedragen van 0 of hoger. Leeg is 'geen grens', al het andere is een fout (NaN).
function price(value) {
  if (value === '' || value == null) return null;
  if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(String(value))) return NaN;
  var n = Number(value);
  return Number.isSafeInteger(n) && n <= MAX_ID ? n : NaN;
}

function cleanSearch(body, tier) {
  var b = body || {};
  // Meerdere zoektermen per zoekopdracht. 'query' blijft de eerste term.
  var terms = cleanList(b.terms != null ? b.terms : [b.query], config.LIMITS.terms, 60, false);
  if (!terms.length) return { error: 'Vul minimaal één zoekterm in' };
  var name = text(b.name, 40) || null;
  var exclude = cleanList(b.exclude, config.LIMITS.exclude, 40, true);
  var platforms = [...new Set(Array.isArray(b.platforms) ? b.platforms : [])];
  if (!platforms.length) return { error: 'Kies minimaal één platform' };
  if (platforms.some(function (p) { return !config.ALL_PLATFORMS.includes(p); })) return { error: 'Kies geldige platforms' };
  if (!config.TIERS[tier] || platforms.some(function (p) { return !config.TIERS[tier].platforms.includes(p); })) {
    return { error: 'Platform niet beschikbaar' };
  }
  var min = price(b.min_price), max = price(b.max_price);
  if (Number.isNaN(min) || Number.isNaN(max)) return { error: 'Gebruik hele, positieve bedragen of 0' };
  if (min !== null && max !== null && min > max) return { error: 'Minimumprijs mag niet hoger zijn dan maximumprijs' };
  // Locatie (Marktplaats): Nederlandse postcode + straal
  var postcode = text(b.postcode, 10).toUpperCase().replace(/\s+/g, '');
  var dist = parseInt(b.distance_km, 10);
  if (postcode && !/^[1-9][0-9]{3}[A-Z]{2}$/.test(postcode)) return { error: 'Vul een geldige postcode in, bijvoorbeeld 3511AB' };
  if (!postcode || DISTANCES.indexOf(dist) === -1) { postcode = null; dist = null; }
  var conditions = (Array.isArray(b.conditions) ? b.conditions : []).filter(function (x, i, a) { return CONDITIONS.indexOf(x) !== -1 && a.indexOf(x) === i; });
  if (conditions.length === CONDITIONS.length) conditions = [];
  var delivery = DELIVERY.indexOf(b.delivery) !== -1 ? b.delivery : null;
  var qf = parseInt(b.quiet_from, 10), qt = parseInt(b.quiet_to, 10);
  if (isNaN(qf) || isNaN(qt) || qf < 0 || qf > 23 || qt < 0 || qt > 23 || qf === qt) { qf = null; qt = null; }
  return {
    query: terms[0], name: name, terms: terms, exclude: exclude, platforms: platforms, min: min, max: max,
    postcode: postcode, dist: dist, conditions: conditions, delivery: delivery, fixed: b.fixed_only === true, qf: qf, qt: qt
  };
}

// Alles wat bepaalt wélke advertenties passen. Verandert dit, dan klopt de oude geschiedenis niet meer.
// Naam en stille uren horen hier bewust niet bij. Werkt op een rij uit de database.
function filterKey(row) {
  return JSON.stringify([
    row.terms && row.terms.length ? row.terms : [row.query], row.exclude || [], (row.platforms || []).slice().sort(),
    row.min_price == null ? null : Number(row.min_price), row.max_price == null ? null : Number(row.max_price),
    row.postcode || null, row.distance_km || null, (row.conditions || []).slice().sort(), row.delivery || null, !!row.fixed_only
  ]);
}
function asRow(c) {
  return { query: c.query, terms: c.terms, exclude: c.exclude, platforms: c.platforms, min_price: c.min, max_price: c.max,
    postcode: c.postcode, distance_km: c.dist, conditions: c.conditions, delivery: c.delivery, fixed_only: c.fixed };
}

function limitError(user, activeCount) {
  if (user.tier !== 'pro') return 'Start eerst je abonnement (' + config.TRIAL_DAYS + ' dagen gratis) om meldingen te krijgen.';
  if (activeCount >= config.LIMITS.searches) return 'Maximum van ' + config.LIMITS.searches + ' zoekopdrachten bereikt.';
  return null;
}

// method: 'create' | 'update' | 'delete'. Geeft { status, data } of { status, error } terug.
// De gebruiker wordt gelockt (FOR UPDATE), zodat gelijktijdige verzoeken de limiet niet kunnen omzeilen.
// De eigenaar wordt gecontroleerd vóórdat er iets aan de geschiedenis verandert, in dezelfde transactie.
async function mutate(pool, chatId, id, body, method) {
  body = body || {};
  if (id != null && (!/^[1-9]\d{0,9}$/.test(String(id)) || Number(id) > MAX_ID)) return { status: 404, error: 'Zoekopdracht niet gevonden' };
  var client = await pool.connect();
  var committed = false;
  try {
    await client.query('BEGIN');
    var user = (await client.query('SELECT tier FROM alert_users WHERE chat_id=$1 FOR UPDATE', [chatId])).rows[0];
    if (!user) return { status: 404, error: 'Gebruiker niet gevonden' };
    var existing;
    if (id != null) {
      existing = (await client.query('SELECT * FROM alert_searches WHERE id=$1 AND chat_id=$2 FOR UPDATE', [id, chatId])).rows[0];
      if (!existing) return { status: 404, error: 'Zoekopdracht niet gevonden' };
    }
    if (method === 'delete') {
      await client.query('DELETE FROM alert_searches WHERE id=$1 AND chat_id=$2', [id, chatId]);
    } else {
      if (body.active != null && typeof body.active !== 'boolean') return { status: 400, error: 'Ongeldige status' };
      var activating = method === 'create' || (body.active === true && !existing.active);
      if (activating) {
        var count = (await client.query('SELECT COUNT(*)::int AS n FROM alert_searches WHERE chat_id=$1 AND active=TRUE', [chatId])).rows[0].n;
        var blocked = limitError(user, count);
        if (blocked) return { status: 403, error: blocked };
      }
      if (method !== 'create' && typeof body.active === 'boolean') {
        // Alleen aan of uit zetten: de rest van de zoekopdracht blijft zoals hij is
        await client.query('UPDATE alert_searches SET active=$1 WHERE id=$2 AND chat_id=$3', [body.active, id, chatId]);
      } else {
        var c = cleanSearch(body, user.tier);
        if (c.error) return { status: 400, error: c.error };
        var values = [c.query, c.name, c.terms, c.exclude, c.platforms, c.min, c.max, c.postcode, c.dist, c.conditions, c.delivery, c.fixed, c.qf, c.qt];
        if (method === 'create') {
          existing = (await client.query(
            'INSERT INTO alert_searches (query, name, terms, exclude, platforms, min_price, max_price, postcode, distance_km, conditions, delivery, fixed_only, quiet_from, quiet_to, chat_id) ' +
            'VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *', values.concat([chatId]))).rows[0];
        } else {
          await client.query(
            'UPDATE alert_searches SET query=$1, name=$2, terms=$3, exclude=$4, platforms=$5, min_price=$6, max_price=$7, postcode=$8, distance_km=$9, ' +
            'conditions=$10, delivery=$11, fixed_only=$12, quiet_from=$13, quiet_to=$14 WHERE id=$15 AND chat_id=$16', values.concat([id, chatId]));
          // Zoekt hij nu iets anders, dan begint hij opnieuw: eerst stil opslaan wat er al staat, daarna pas melden
          if (filterKey(existing) !== filterKey(asRow(c))) {
            await client.query('UPDATE alert_searches SET seeded=FALSE, last_checked_at=NULL WHERE id=$1 AND chat_id=$2', [id, chatId]);
            await client.query('DELETE FROM alert_seen WHERE search_id=$1', [id]);
            await client.query('DELETE FROM alert_platform_state WHERE search_id=$1', [id]);
          }
        }
      }
    }
    await client.query('COMMIT');
    committed = true;
    return { status: 200, data: method === 'create' ? existing : { ok: true } };
  } finally {
    // Elke vroege return en elke fout hierboven draait alles terug
    if (!committed) { try { await client.query('ROLLBACK'); } catch (x) { /* verbinding al weg */ } }
    client.release();
  }
}

module.exports = { cleanSearch: cleanSearch, mutate: mutate, filterKey: filterKey, DISTANCES: DISTANCES, CONDITIONS: CONDITIONS, DELIVERY: DELIVERY };
