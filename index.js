// Start van FlipScan Alerts.
// Dit bestand laden (zoals de tests doen) start niets. De server, de Telegram webhook en de achtergrondtaken
// starten alleen als je het direct draait: node index.js
// De app zelf staat in src/app.js, de routes in src/routes/.
var createApp = require('./src/app');

var stripe = process.env.STRIPE_SECRET_KEY ? require('stripe')(process.env.STRIPE_SECRET_KEY) : null;
var app = createApp({ stripe: stripe });

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// De database is bij het opstarten op Railway soms nog niet bereikbaar: een paar keer proberen
async function initDatabase(db) {
  for (var attempt = 1; ; attempt++) {
    try { return await db.init(); } catch (e) {
      if (attempt >= 5) throw e;
      console.error('Database nog niet bereikbaar (poging ' + attempt + '): ' + e.message);
      await sleep(3000);
    }
  }
}

async function setupTelegram(tg) {
  var token = process.env.TELEGRAM_BOT_TOKEN;
  var hookBase = process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : process.env.BASE_URL;
  if (!token || !hookBase) return console.log('Telegram webhook niet ingesteld (geen TELEGRAM_BOT_TOKEN of adres)');
  await tg.call('setWebhook', { url: hookBase + '/tg/webhook', secret_token: tg.webhookSecret(token), allowed_updates: ['message'] });
  await tg.call('setMyCommands', { commands: [
    { command: 'login', description: 'Dashboard openen' },
    { command: 'zoekopdrachten', description: 'Je zoekopdrachten' },
    { command: 'pauze', description: 'Meldingen pauzeren' },
    { command: 'hervat', description: 'Meldingen hervatten' }
  ] });
}

async function start() {
  var db = require('./src/db');
  var tg = require('./src/telegram');
  var worker = require('./src/worker');
  await initDatabase(db);
  var port = process.env.PORT || 3000;
  var server = app.listen(port, function () { console.log('FlipScan Alerts draait op poort ' + port); });

  // Netjes stoppen bij een deploy: geen nieuwe verzoeken meer, lopend werk afmaken, dan pas afsluiten
  var stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log('Afsluiten...');
    worker.stop();
    server.close(function () { db.pool.end().catch(function () {}).then(function () { process.exit(0); }); });
    if (server.closeIdleConnections) server.closeIdleConnections();
    setTimeout(function () { process.exit(0); }, 10000).unref();
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await setupTelegram(tg);

  // DISABLE_JOBS=1: alleen de website en de API, zonder scrapers, meldingen, kanaal en video (handig lokaal)
  if (process.env.DISABLE_JOBS === '1') return console.log('Achtergrondtaken staan uit (DISABLE_JOBS=1)');
  worker.start();
  require('./src/livefeed').start();
  setInterval(function () { db.cleanup().catch(function (e) { console.error('[db] opruimen:', e.message); }); }, 6 * 60 * 60 * 1000);
  try {
    var growth = require('./src/growth');
    await growth.init(stripe);
    growth.start();
    require('./src/video').start();
  } catch (e) {
    console.error('[growth] start:', e.message);
  }
}

module.exports = { app: app, start: start };

if (require.main === module) {
  // Een vergeten catch ergens in een achtergrondtaak mag de hele server niet meenemen
  process.on('unhandledRejection', function (e) { console.error('Onverwachte fout:', e && e.message ? e.message : e); });
  start().catch(function (e) {
    console.error('Start mislukt:', e);
    process.exit(1);
  });
}
