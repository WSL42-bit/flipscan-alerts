// Matchlogica: wat is rommel, wat sluit een gebruiker uit, wat valt binnen de filters en wanneer is het stil.
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/matching');

const item = extra => ({ title: 'Nintendo Switch OLED wit', price: 220, ...extra });
const search = extra => ({ query: 'nintendo switch', ...extra });

test('junk filter removes accessories, parts and broken items, unless the user searches for them', () => {
  for (const title of ['iPhone 13 hoesje zwart', 'iPhone 13 screen protector', 'iPhone 13 voor onderdelen', 'iPhone 13 DEFECT', 'iPhone 13 (kapot)', 'Lege doos iPhone 13', 'iPhone 13 ruilen tegen Samsung', 'Gezocht: iPhone 13', 'iPhone 13 oplader']) {
    assert.equal(m.junk(title, 'iphone 13'), true, title);
    assert.equal(m.matches({ title, price: 100 }, { query: 'iphone 13' }), false, title);
  }
  for (const title of ['iPhone 13 128GB zwart', 'iPhone 13 Pro, nette staat', 'iPhone 13 met originele doos', 'Showcase iPhone 13']) {
    assert.equal(m.junk(title, 'iphone 13'), false, title);
  }
  // Alleen hele woorden: 'cases' in 'showcases' of 'skin' in 'skinny' is geen rommel
  assert.equal(m.junk('Skinny jeans Levi', 'levi'), false);
  // Wie zelf op een hoesje zoekt, krijgt hoesjes
  assert.equal(m.junk('iPhone 13 hoesje leer', 'iphone 13 hoesje'), false);
  assert.equal(m.matches({ title: 'iPhone 13 hoesje leer', price: 10 }, { query: 'iphone 13 hoesje' }), true);
});

test('exclude words match whole words and word starts, case-insensitive', () => {
  assert.equal(m.excluded('Nintendo Switch Lite geel', ['lite']), true);
  assert.equal(m.excluded('Nintendo Switch LITE', ['Lite']), true);
  assert.equal(m.excluded('Nintendo Switch games bundel', ['game']), true);   // begin van een woord
  assert.equal(m.excluded('Nintendo Switch elite controller', ['lite']), false); // midden in een woord telt niet
  assert.equal(m.excluded('Nintendo Switch', []), false);
  assert.equal(m.excluded('Nintendo Switch', null), false);
  assert.equal(m.excluded('Nintendo Switch', ['', '  ']), false);
  assert.equal(m.matches(item({ title: 'Nintendo Switch Lite' }), search({ exclude: ['lite'] })), false);
  assert.equal(m.matches(item(), search({ exclude: ['lite'] })), true);
});

test('every search word must be in the title', () => {
  assert.equal(m.matches(item(), search()), true);
  assert.equal(m.matches(item({ title: 'NINTENDO   SWITCH' }), search()), true);
  assert.equal(m.matches(item({ title: 'Nintendo Wii' }), search()), false);
  assert.equal(m.matches(item({ title: null }), search()), false);
});

test('price filter: bounds are inclusive, zero maximum counts, unknown price is dropped when a filter is set', () => {
  assert.equal(m.matches(item({ price: 100 }), search({ min_price: 100, max_price: 300 })), true);
  assert.equal(m.matches(item({ price: 300 }), search({ min_price: 100, max_price: 300 })), true);
  assert.equal(m.matches(item({ price: 99.99 }), search({ min_price: 100 })), false);
  assert.equal(m.matches(item({ price: 300.01 }), search({ max_price: 300 })), false);
  assert.equal(m.matches(item({ price: 0 }), search({ max_price: 0 })), true);
  assert.equal(m.matches(item({ price: 1 }), search({ max_price: 0 })), false);
  assert.equal(m.matches(item({ price: null }), search({ max_price: 300 })), false);
  assert.equal(m.matches(item({ price: null }), search({ min_price: 50 })), false);
  // Geen filter (of minimum 0): onbekende prijs mag door, anders missen we 'bieden' advertenties
  assert.equal(m.matches(item({ price: null }), search()), true);
  assert.equal(m.matches(item({ price: null }), search({ min_price: 0, max_price: null })), true);
});

test('extra filters: condition, delivery and fixed price; unknown values pass', () => {
  assert.equal(m.matches(item({ condition: 'gebruikt' }), search({ conditions: ['nieuw', 'zgan'] })), false);
  assert.equal(m.matches(item({ condition: 'zgan' }), search({ conditions: ['nieuw', 'zgan'] })), true);
  assert.equal(m.matches(item({ condition: null }), search({ conditions: ['nieuw'] })), true);
  assert.equal(m.matches(item({ delivery: 'ophalen' }), search({ delivery: 'verzenden' })), false);
  assert.equal(m.matches(item({ delivery: 'beide' }), search({ delivery: 'verzenden' })), true);
  assert.equal(m.matches(item({ delivery: null }), search({ delivery: 'verzenden' })), true);
  assert.equal(m.matches(item({ fixed: false }), search({ fixed_only: true })), false);
  assert.equal(m.matches(item({ fixed: true }), search({ fixed_only: true })), true);
  assert.equal(m.matches(item({ price: null, fixed: true }), search({ fixed_only: true })), false);
});

test('quiet hours work within a day and across midnight', () => {
  const night = { quiet_from: 23, quiet_to: 7 };
  assert.deepEqual([22, 23, 0, 6, 7, 12].map(h => m.quiet(night, h)), [false, true, true, true, false, false]);
  const day = { quiet_from: 9, quiet_to: 17 };
  assert.deepEqual([8, 9, 16, 17, 23].map(h => m.quiet(day, h)), [false, true, true, false, false]);
  assert.equal(m.quiet({ quiet_from: null, quiet_to: null }, 3), false);
  assert.equal(m.quiet({ quiet_from: 5, quiet_to: 5 }, 5), false);
  assert.equal(m.quiet({ quiet_from: 0, quiet_to: 6 }, 0), true); // 0 is een geldig uur, geen 'leeg'
});

test('Amsterdam hour follows summer and winter time', () => {
  assert.equal(m.amsHour(new Date('2026-01-15T22:30:00Z')), 23); // wintertijd: UTC+1
  assert.equal(m.amsHour(new Date('2026-07-15T22:30:00Z')), 0);  // zomertijd: UTC+2
  const now = m.amsHour();
  assert.ok(Number.isInteger(now) && now >= 0 && now <= 23);
});

test('freshness: only listings placed within 90 minutes, unknown time is trusted unless checking was paused', () => {
  const now = Date.now();
  assert.equal(m.isRecent({ createdAt: now - 5 * 60000 }, now, false), true);
  assert.equal(m.isRecent({ createdAt: now - 89 * 60000 }, now, false), true);
  assert.equal(m.isRecent({ createdAt: now - 91 * 60000 }, now, false), false);
  assert.equal(m.isRecent({ createdAt: 0 }, now, false), false);              // 'gisteren of ouder' van Marktplaats
  assert.equal(m.isRecent({ createdAt: null }, now, false), true);
  assert.equal(m.isRecent({}, now, false), true);
  assert.equal(m.isRecent({ createdAt: null }, now, true), false);            // na een lange pauze niet gokken
  assert.equal(m.isRecent({ createdAt: now - 5 * 60000 }, now, true), true);  // aantoonbaar net geplaatst mag wel
});
