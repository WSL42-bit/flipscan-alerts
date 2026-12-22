// Gratis Telegram dealskanaal (@FlipScanDeals) dat zichzelf vult met echte deals uit de live feed,
// met een knop naar de bot. De planner in growth.js bepaalt wanneer er gepost wordt.
var db = require('./db');
var tg = require('./telegram');
var livefeed = require('./livefeed');

var CHANNEL = process.env.TELEGRAM_CHANNEL || '@FlipScanDeals';
var BOT = process.env.TELEGRAM_BOT_USERNAME || 'FlipScanAlertsBot';
var DELAY_MIN = 15;          // kanaal post pas als we de deal minstens 15 min geleden vonden
var POST_EVERY_MIN = 40;     // tussen 08:00 en 23:00
var PLATFORM = { marktplaats: '🟠 Marktplaats', vinted: '🟢 Vinted', ebay: '🔵 eBay' };
var lastChannelError = 0;

// founderLeft: aantal founder plekken dat nog vrij is (0 = founder deal niet noemen)
async function postDeal(founderLeft) {
  var c = livefeed.get();
  var cutoff = Date.now() - DELAY_MIN * 60 * 1000;
  var candidates = c.items.filter(function (it) { return it.seenAt && it.seenAt <= cutoff; });
  if (!candidates.length) return;
  var posted = (await db.pool.query('SELECT item_id FROM channel_posts WHERE posted_at > NOW() - INTERVAL \'7 days\'')).rows.map(function (r) { return r.item_id; });
  var lastQ = (await db.pool.query("SELECT v FROM growth_kv WHERE k='last_channel_query'")).rows[0];
  var pick = candidates.filter(function (it) { return posted.indexOf(it.id) === -1 && (!lastQ || it.query !== lastQ.v); })[0] ||
             candidates.filter(function (it) { return posted.indexOf(it.id) === -1; })[0];
  if (!pick) return;
  var mins = Math.round((Date.now() - pick.seenAt) / 60000);
  var caption = '<b>' + tg.esc(pick.title) + '</b>\n💶 €' + String(pick.price).replace('.', ',') + '\n' +
    PLATFORM[pick.platform] + (pick.location ? ' · ' + tg.esc(pick.location) : '') + '\n\n' +
    '⏱ FlipScan vond deze ' + mins + ' min geleden. Met Pro krijg je dit soort deals binnen een minuut, voor je eigen zoekopdracht.' +
    (founderLeft > 0 ? '\n🔥 Founder deal: €9,99 p/m voor de eerste 100 (nog ' + founderLeft + ' plekken)' : '');
  var markup = { inline_keyboard: [
    [{ text: 'Bekijk advertentie', url: pick.url }],
    [{ text: '⚡ Zelf als eerste? 2 dagen gratis', url: 'https://t.me/' + BOT + '?start=src_kanaal' }]
  ] };
  var r = await tg.call('sendPhoto', { chat_id: CHANNEL, photo: pick.image, caption: caption, parse_mode: 'HTML', reply_markup: markup });
  if (!r.ok) {
    if (Date.now() - lastChannelError > 6 * 3600 * 1000) {
      lastChannelError = Date.now();
      console.error('[kanaal] ' + CHANNEL + ' post mislukt (is de bot admin van het kanaal?): ' + (r.description || ''));
    }
    return;
  }
  await db.pool.query('INSERT INTO channel_posts (item_id) VALUES ($1) ON CONFLICT DO NOTHING', [pick.id]);
  await db.pool.query("INSERT INTO growth_kv (k, v) VALUES ('last_channel_query', $1) ON CONFLICT (k) DO UPDATE SET v=$1", [pick.query]);
}

async function postPromo(founderLeft) {
  var text = founderLeft > 0
    ? '🔥 <b>Founder deal</b>\n\nDe eerste 100 abonnees betalen <b>€9,99 per maand</b> in plaats van €14,99, zolang je abonnement loopt. Nog <b>' + founderLeft + '</b> plekken.\n\nJe krijgt elke nieuwe advertentie die past bij jouw zoekopdracht binnen een minuut op je telefoon. Marktplaats, Vinted en eBay, 25 zoekopdrachten, elk met prijsfilter. Eerst 2 dagen gratis.'
    : '⚡ <b>Waarom wachten op dit kanaal?</b>\n\nMet FlipScan Pro krijg je elke nieuwe advertentie die past bij jouw zoekopdracht binnen een minuut. Marktplaats, Vinted en eBay, 25 zoekopdrachten met prijsfilter. 2 dagen gratis.';
  await tg.call('sendMessage', { chat_id: CHANNEL, text: text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'Start 2 dagen gratis', url: 'https://t.me/' + BOT + '?start=src_kanaal' }]] } });
}

module.exports = { postDeal: postDeal, postPromo: postPromo, CHANNEL: CHANNEL, POST_EVERY_MIN: POST_EVERY_MIN };
