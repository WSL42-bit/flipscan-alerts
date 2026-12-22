// Pure matchlogica: past een advertentie bij een zoekopdracht? Geen database en geen netwerk,
// dus los te testen. Wordt gebruikt door de worker.
var MAX_AGE_MS = 90 * 60 * 1000; // alleen advertenties die de laatste 90 minuten geplaatst zijn

// Accessoires, onderdelen en rommel eruit, tenzij de gebruiker daar zelf op zoekt
var JUNK = ['hoes', 'hoesje', 'hoesjes', 'case', 'cases', 'cover', 'coque', 'hülle', 'custodia', 'funda', 'screen protector', 'screenprotector', 'beschermglas', 'tempered glass', 'panzerglas', 'onderdeel', 'onderdelen', 'parts', 'for parts', 'pour pièces', 'ricambi', 'motherboard', 'logic board', 'moederbord', 'defect', 'kapot', 'broken', 'cracked', 'lege doos', 'empty box', 'box only', 'alleen doos', 'gezocht', 'ruilen', 'ruil', 'kabel', 'lader', 'charger', 'oplader', 'sticker', 'skin', 'dummy', 'replica'];

// Titel naar losse woorden met een spatie ervoor en erna, zodat we op hele woorden kunnen zoeken
function words(text) {
  return ' ' + String(text == null ? '' : text).toLowerCase().replace(/[^a-z0-9äöüéèàç ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

function junk(title, query) {
  var t = words(title);
  var q = String(query || '').toLowerCase();
  for (var i = 0; i < JUNK.length; i++) {
    if (q.indexOf(JUNK[i]) !== -1) continue; // de gebruiker zoekt hier zelf op
    if (t.indexOf(' ' + JUNK[i] + ' ') !== -1) return true;
  }
  return false;
}

// Uitsluitwoorden van de gebruiker: het woord (of het begin van een woord) komt in de titel voor
function excluded(title, list) {
  if (!list || !list.length) return false;
  var t = words(title);
  for (var i = 0; i < list.length; i++) {
    var w = words(list[i]).trim();
    if (w && t.indexOf(' ' + w) !== -1) return true;
  }
  return false;
}

function matches(item, s) {
  var title = String(item.title || '').toLowerCase();
  var query = String(s.query || '').toLowerCase();
  if (excluded(title, s.exclude)) return false;
  if (junk(title, query)) return false;
  var need = query.split(/\s+/).filter(function (w) { return w.length > 1; });
  for (var i = 0; i < need.length; i++) if (title.indexOf(need[i]) === -1) return false;
  // Prijsfilter: 0 als maximum telt (alleen gratis). Is de prijs onbekend, dan kunnen we het filter
  // niet controleren en laten we de advertentie weg.
  var hasMin = s.min_price != null && s.min_price > 0;
  var hasMax = s.max_price != null;
  if (hasMin || hasMax) {
    if (item.price == null) return false;
    if (hasMin && item.price < s.min_price) return false;
    if (hasMax && item.price > s.max_price) return false;
  }
  // Extra filters: een onbekende waarde laten we door, anders missen we deals
  if (s.conditions && s.conditions.length && item.condition && s.conditions.indexOf(item.condition) === -1) return false;
  if (s.delivery && item.delivery && item.delivery !== 'beide' && item.delivery !== s.delivery) return false;
  if (s.fixed_only && (item.price == null || item.fixed === false)) return false;
  return true;
}

// Uur van de dag in Nederlandse tijd
function amsHour(date) {
  return parseInt(new Intl.DateTimeFormat('nl-NL', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Amsterdam' }).format(date || new Date()), 10);
}

// Stille uren, bijvoorbeeld 23 tot 7. hour is alleen voor tests, standaard het uur van nu.
function quiet(s, hour) {
  if (s.quiet_from == null || s.quiet_to == null || s.quiet_from === s.quiet_to) return false;
  var h = hour == null ? amsHour() : hour;
  return s.quiet_from < s.quiet_to ? (h >= s.quiet_from && h < s.quiet_to) : (h >= s.quiet_from || h < s.quiet_to);
}

// Net geplaatst? Kennen we de plaatsingstijd, dan moet die binnen 90 minuten liggen. Kennen we die niet,
// dan vertrouwen we op 'voor het eerst gezien', behalve na een lange pauze in het checken (stale):
// dan kan de advertentie al uren oud zijn.
function isRecent(item, now, stale) {
  if (item.createdAt == null) return !stale;
  return item.createdAt > 0 && now - item.createdAt < MAX_AGE_MS;
}

module.exports = { JUNK: JUNK, MAX_AGE_MS: MAX_AGE_MS, junk: junk, excluded: excluded, matches: matches, amsHour: amsHour, quiet: quiet, isRecent: isRecent };
