// Publieke site: statische bestanden, pagina's, dashboard, sitemap, robots, inloggen en uitloggen
var express = require('express');
var path = require('path');
var fs = require('fs');
var crypto = require('crypto');

var LONG = 'public, max-age=31536000, immutable';
var SHORT = 'public, max-age=300';

module.exports = function (ctx) {
  var router = express.Router();
  var render = ctx.render;
  var auth = ctx.auth;

  // Zelfde versienummer als render.js in de pagina's zet (?v=eerste 8 tekens van de md5 van het bestand)
  var hashes = {};
  function fileVersion(file, stat) {
    var key = file + ':' + (stat ? stat.mtimeMs : '');
    if (!hashes[key]) {
      try { hashes[key] = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8); } catch (e) { hashes[key] = 'x'; }
    }
    return hashes[key];
  }

  // Lettertypes en bestanden met de juiste ?v= veranderen nooit meer: een jaar cachen.
  // Klopt de versie niet (oude pagina, of een deploy die nog bezig is), dan kort, zodat niemand een jaar lang een oud bestand houdt.
  router.use('/assets', express.static(path.join(render.PUB, 'assets'), {
    setHeaders: function (res, file, stat) {
      var v = res.req.query ? res.req.query.v : null;
      var fixed = /\.woff2$/.test(file) || (typeof v === 'string' && v === fileVersion(file, stat));
      res.set('Cache-Control', fixed ? LONG : SHORT);
    }
  }));
  router.use('/img', express.static(path.join(render.PUB, 'img'), { maxAge: '1d' }));

  render.PAGES.forEach(function (p) {
    if (p.url === '/404') return;
    router.get(p.url, function (req, res) { res.type('html').send(render.renderPage(p)); });
  });
  router.get('/dashboard', function (req, res) { res.type('html').send(render.renderDashboard()); });
  router.get('/sitemap.xml', function (req, res) { res.type('application/xml').send(render.sitemap()); });
  router.get('/robots.txt', function (req, res) { res.type('text/plain').send(render.robots()); });

  // Link uit de bot: geldig token omzetten naar een sessiecookie van 30 dagen
  router.get('/login', function (req, res) {
    res.set('Cache-Control', 'no-store');
    var p = auth.verify(req.query.t);
    if (!p || p.k !== 'login') return res.status(401).type('text/plain').send('Link verlopen. Stuur /login naar de bot voor een nieuwe.');
    res.setHeader('Set-Cookie', 'fsa=' + auth.sessionToken(p.c) + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000');
    res.redirect('/dashboard');
  });

  router.post('/logout', function (req, res) {
    res.setHeader('Set-Cookie', 'fsa=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
    res.json({ ok: true });
  });

  router.get('/health', function (req, res) { res.json({ ok: true }); });

  return router;
};
