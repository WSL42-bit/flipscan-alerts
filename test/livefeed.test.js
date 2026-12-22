// Live feed op de homepage: alleen echte, complete producten. Geen coins, accounts, codes of losse spellen.
const test = require('node:test');
const assert = require('node:assert/strict');
const livefeed = require('../src/livefeed');

const q = name => livefeed.QUERIES.find(x => x.query === name);
const ok = (query, title, price, extra) => livefeed.matches({ title, price, platform: 'marktplaats', ...extra }, q(query));

test('real products pass', () => {
  assert.equal(ok('playstation 5', 'PlayStation 5 Slim Disc Edition 1TB', 380), true);
  assert.equal(ok('playstation 5', 'Sony Playstation 5 met 2 controllers', 350), true);
  assert.equal(ok('playstation 5', 'PlayStation 5 Digital Edition', 300), true);
  assert.equal(ok('nintendo switch', 'Nintendo Switch OLED wit', 220), true);
  assert.equal(ok('iphone 13', 'Apple iPhone 13 128GB Midnight', 330), true);
  assert.equal(ok('airpods pro', 'Apple AirPods Pro 2 met oplaadcase', 140), true);
  assert.equal(ok('ray-ban', 'Ray Ban Wayfarer zonnebril', 60), true);
});

test('coins, accounts, codes and gift cards are not products', () => {
  for (const title of [
    'EA SPORTS FC 26 50 Millionen Coins PS5 PlayStation 5', 'FC 26 Ultimate Team munten Playstation 5', 'Fortnite account Playstation 5 met skins',
    'PlayStation 5 PSN gift card 250 euro', 'Playstation 5 giftcard', 'Playstation 5 cadeaukaart', 'PlayStation 5 tegoed code', 'Playstation 5 download code',
    'PS Plus abonnement 12 maanden Playstation 5', 'PlayStation 5 Game Pass key', 'V-Bucks Playstation 5', 'GTA Konto Playstation 5 Guthaben'
  ]) assert.equal(ok('playstation 5', title, 250), false, title);
});

test('games, other consoles and big accessories do not count as the console', () => {
  for (const title of ['Playstation 5 games pakket 12 stuks', 'Spiele Sammlung PlayStation 5', 'PlayStation 5 VR2 bril', 'Playstation 5 racestuur Logitech', 'Playstation 4 en Playstation 5 spellen', 'Samsung TV voor Playstation 5']) {
    assert.equal(ok('playstation 5', title, 250), false, title);
  }
  for (const title of ['Nintendo Switch games bundel', 'Nintendo Switch Lite turquoise', 'Nintendo Switch 2 nieuw', 'Nintendo Switch spellen']) {
    assert.equal(ok('nintendo switch', title, 150), false, title);
  }
  assert.equal(ok('iphone 13', 'iPhone 14 of iPhone 13', 300), false);
  assert.equal(ok('iphone 13', 'iPhone 13 scherm reparatie', 200), false);
});

test('broken, locked, wanted, rental and fake listings are dropped', () => {
  for (const title of ['iPhone 13 defect', 'iPhone 13 Defekt für Bastler', 'iPhone 13 iCloud locked', 'iPhone 13 gesperrt', 'Gezocht iPhone 13', 'iPhone 13 te huur', 'iPhone 13 replica', 'iPhone 13 namaak', 'iPhone 13 alleen doos', 'iPhone 13 ruilen']) {
    assert.equal(ok('iphone 13', title, 300), false, title);
  }
});

test('price range, unknown price and eBay outside NL/BE/DE are dropped', () => {
  assert.equal(ok('playstation 5', 'PlayStation 5', 199), false);
  assert.equal(ok('playstation 5', 'PlayStation 5', 601), false);
  assert.equal(ok('playstation 5', 'PlayStation 5', null), false);
  assert.equal(ok('playstation 5', 'PlayStation 5', 400, { platform: 'ebay', location: 'IT' }), false);
  assert.equal(ok('playstation 5', 'PlayStation 5', 400, { platform: 'ebay', location: 'DE' }), true);
});

test('median asking price only for single, comparable products', () => {
  const withStats = livefeed.QUERIES.filter(x => x.stats).map(x => x.query);
  for (const brand of ['nike dunk', 'stone island', 'ray-ban', 'lego star wars', 'gazelle fiets', 'dyson', 'canon eos']) {
    assert.ok(!withStats.includes(brand), brand + ' heeft te uiteenlopende prijzen voor een mediaan');
  }
  assert.ok(withStats.includes('playstation 5') && withStats.includes('iphone 13'));
});

test('a paused or failing platform does not break the feed, the others still show', async () => {
  const S = livefeed.scrapers;
  const orig = { ...S };
  const err = console.error;
  const logged = [];
  console.error = m => logged.push(String(m));
  try {
    S.marktplaats = { search: async () => [{ id: 'm1', title: 'iPhone 13 128GB', price: 300, image: 'https://x/y.jpg', platform: 'marktplaats' }] };
    S.vinted = { search: async () => { throw new Error('Vinted HTTP 403'); } };
    S.ebay = { search: async () => { throw Object.assign(new Error('eBay staat op pauze'), { skipped: true }); } };
    await livefeed.refresh();
    const feed = livefeed.get();
    assert.ok(feed.items.length >= 1);
    assert.ok(feed.items.every(it => it.platform === 'marktplaats'));
    assert.ok(logged.some(m => m.includes('Vinted HTTP 403')), 'een echte fout staat in de log');
    assert.ok(!logged.some(m => m.includes('pauze')), 'overslaan is geen fout en hoort niet in de log');
  } finally {
    Object.assign(S, orig);
    console.error = err;
  }
});
