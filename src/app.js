// Bouwt de Express app. Alles wat de app nodig heeft (database, Stripe, Telegram) komt binnen via deps,
// zodat tests een nep-versie kunnen meegeven. Hier start niets: geen database, geen timers, geen poort.
var express = require('express');

// Het enige van buiten: het meetscript dat Cloudflare zelf aan elke pagina toevoegt (Web Analytics, zonder cookies)
var CSP = "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; " +
  "font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function createApp(deps) {
  deps = deps || {};
  var ctx = {
    pool: deps.pool || require('./db').pool,
    stripe: deps.stripe || null,
    telegram: deps.telegram || require('./telegram'),
    growth: deps.growth || require('./growth'),
    livefeed: deps.livefeed || require('./livefeed'),
    platforms: deps.platforms || require('./platforms'),
    video: deps.video || require('./video'),
    render: deps.render || require('./render'),
    origin: deps.origin || require('./origin'),
    auth: require('./auth'),
    config: require('./config'),
    env: deps.env || process.env
  };

  var app = express();
  app.disable('x-powered-by');

  // Beveiligingsheaders op elk antwoord
  app.use(function (req, res, next) {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': CSP
    });
    next();
  });

  app.use(require('./routes/stripe')(ctx)); // vóór express.json(): heeft de ruwe body nodig
  app.use(express.json({ limit: '100kb' }));
  app.use(require('./routes/pages')(ctx));
  app.use(require('./routes/api')(ctx));
  app.use(require('./routes/bot')(ctx));

  // Onbekend adres: JSON voor de API, anders de nette 404 pagina
  app.use(function (req, res) {
    if (req.path.indexOf('/api/') === 0) return res.status(404).json({ error: 'Niet gevonden' });
    res.status(404).type('html').send(ctx.render.render404());
  });

  // Vangnet voor fouten in routes (ook async, via wrap)
  app.use(function (err, req, res, next) { // eslint-disable-line no-unused-vars
    var status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(req.method + ' ' + req.path + ':', err && err.message);
    if (res.headersSent) return;
    res.status(status).json({ error: status === 500 ? 'Er ging iets mis' : 'Ongeldig verzoek' });
  });

  return app;
}

module.exports = createApp;
