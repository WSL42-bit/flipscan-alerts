// Bouwt alle pagina's uit public/*.html met de gedeelde kop en voet uit public/partials.
// Gebruikt door de server (src/routes/pages.js) en door scripts/preview.js.
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var PUB = path.join(__dirname, '..', 'public');
var SITE = require('./origin')();
var BOT = process.env.TELEGRAM_BOT_USERNAME || 'FlipScanAlertsBot';
var FOUNDER = process.env.FOUNDER_ENABLED === '1';
// Het gelicentieerde merklettertype is optioneel: staan de bestanden er (zie public/assets/fonts/LEESMIJ.txt), dan gebruikt de site het
var APERCU = fs.existsSync(path.join(PUB, 'assets', 'fonts', 'ApercuMonoPro-Medium.woff2'));
// Het bel-logo (zelfde vorm als de favicon), te gebruiken als {{BELL}}
var BELL_SVG = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 11.5V6.5a5 5 0 0 1 10 0v5l1.5 1.5h-13L3 11.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';

// Alle pagina's: url, bronbestand, titel, omschrijving, actief menu-item, extra css en js uit /assets
var PAGES = [
  { url: '/', file: 'home.html', css: ['home'], js: ['live', 'home'], title: 'FlipScan | Als eerste bij elke nieuwe advertentie', desc: 'Krijg binnen een minuut een Telegram melding van nieuwe advertenties op Marktplaats, Vinted en eBay. Sneller kopen, beter flippen. 2 dagen gratis.' },
  { url: '/hoe-het-werkt', file: 'hoe-het-werkt.html', css: ['pages'], title: 'Hoe het werkt | FlipScan', desc: 'In twee minuten ingesteld: Telegram bot, zoekopdracht, meldingen van nieuwe advertenties op Marktplaats, Vinted en eBay.', nav: 'hoe' },
  { url: '/prijzen', file: 'prijzen.html', css: ['pages'], title: 'Prijzen | FlipScan', desc: 'FlipScan kost €4,99 per week of €14,99 per maand. De eerste 2 dagen gratis, altijd opzegbaar.', nav: 'prijzen' },
  { url: '/academy', file: 'academy.html', css: ['pages'], title: 'Academy | FlipScan', desc: 'Gratis gidsen over flippen op Marktplaats, Vinted en eBay.', nav: 'academy' },
  { url: '/academy/beginnen-met-flippen', file: 'academy/beginnen-met-flippen.html', css: ['pages'], title: 'Beginnen met flippen: je eerste €100 winst | FlipScan Academy', desc: 'Wat je koopt, hoeveel je biedt en hoe je het weer verkoopt.', nav: 'academy' },
  { url: '/academy/goede-zoekopdracht', file: 'academy/goede-zoekopdracht.html', css: ['pages'], title: 'De perfecte zoekopdracht instellen | FlipScan Academy', desc: 'Zoektermen, uitsluitwoorden en prijsfilters die alleen echte deals doorlaten.', nav: 'academy' },
  { url: '/academy/veilig-kopen', file: 'academy/veilig-kopen.html', css: ['pages'], title: 'Veilig kopen en oplichters herkennen | FlipScan Academy', desc: 'De rode vlaggen die je bij elke tweedehands advertentie checkt.', nav: 'academy' },
  { url: '/voorwaarden', file: 'voorwaarden.html', css: ['pages'], title: 'Voorwaarden en privacy | FlipScan', desc: 'Algemene voorwaarden en privacyverklaring van FlipScan.' },
  { url: '/404', file: '404.html', css: ['pages'], title: 'Pagina niet gevonden | FlipScan', desc: 'Deze pagina bestaat niet.', noindex: true }
];
var DASHBOARD = { url: '/dashboard', file: 'dashboard.html', css: ['dashboard'], js: ['dashboard'], title: 'Dashboard | FlipScan', desc: 'Beheer je zoekopdrachten en je abonnement.', noindex: true, nav: 'dashboard' };

// dev = true (scripts/preview.js): bestanden bij elk verzoek opnieuw lezen, zodat je wijzigingen direct ziet
var state = { dev: false, files: {}, versions: {}, pages: {} };
function read(f) {
  if (!state.dev && state.files[f] != null) return state.files[f];
  return (state.files[f] = fs.readFileSync(path.join(PUB, f), 'utf8'));
}
// Versie per bestand: na elke update laden browsers en Cloudflare meteen de nieuwe CSS/JS
function version(file) {
  if (!state.dev && state.versions[file]) return state.versions[file];
  var v = '';
  try { v = crypto.createHash('md5').update(fs.readFileSync(path.join(PUB, 'assets', file))).digest('hex').slice(0, 8); } catch (e) { v = 'x'; }
  return (state.versions[file] = v);
}
function asset(file) { return '/assets/' + file + '?v=' + version(file); }
function attr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }

function head(p) {
  var url = SITE + (p.url === '/' ? '' : p.url);
  var css = ['site'].concat(APERCU ? ['apercu'] : [], p.css || []);
  return '<!doctype html>\n<html lang="nl"' + (FOUNDER ? ' data-founder' : '') + '>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n' +
    '<title>' + attr(p.title) + '</title>\n<meta name="description" content="' + attr(p.desc) + '">\n' +
    (p.noindex ? '<meta name="robots" content="noindex">\n' : '<link rel="canonical" href="' + url + '">\n') +
    '<meta property="og:type" content="website">\n<meta property="og:site_name" content="FlipScan Alerts">\n<meta property="og:locale" content="nl_NL">\n' +
    '<meta property="og:title" content="' + attr(p.title) + '">\n<meta property="og:description" content="' + attr(p.desc) + '">\n' +
    '<meta property="og:url" content="' + url + '">\n<meta property="og:image" content="' + SITE + '/img/og.jpg">\n<meta name="twitter:card" content="summary_large_image">\n' +
    '<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">\n<meta name="theme-color" content="#086288">\n' +
    '<link rel="preload" href="/assets/fonts/GeistMono.woff2" as="font" type="font/woff2" crossorigin>\n' +
    '<link rel="preload" href="/assets/fonts/Geist.woff2" as="font" type="font/woff2" crossorigin>\n' +
    css.map(function (c) { return '<link rel="stylesheet" href="' + asset(c + '.css') + '">'; }).join('\n') + '\n</head>\n';
}

function build(p) {
  var header = read('partials/header.html');
  if (p.nav) header = header.replace('data-nav="' + p.nav + '"', 'data-nav="' + p.nav + '" aria-current="page"');
  var js = ['site'].concat(p.js || []);
  var html = head(p) + '<body' + (p.nav === 'dashboard' ? ' class="app"' : '') + '>\n' + header + '\n<main id="main">\n' + read(p.file) + '\n</main>\n' + read('partials/footer.html') + '\n' +
    js.map(function (j) { return '<script src="' + asset(j + '.js') + '" defer></script>'; }).join('\n') + '\n</body>\n</html>\n';
  return html.replace(/\{\{BOT\}\}/g, BOT).replace(/\{\{BELL\}\}/g, BELL_SVG).replace(/\{\{YEAR\}\}/g, String(new Date().getFullYear()));
}

function renderPage(p) {
  if (!state.dev && state.pages[p.url]) return state.pages[p.url];
  return (state.pages[p.url] = build(p));
}
function renderDashboard() { return renderPage(DASHBOARD); }
function render404() { return renderPage(PAGES[PAGES.length - 1]); }

function sitemap() {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PAGES.filter(function (p) { return !p.noindex; }).map(function (p) { return '  <url><loc>' + SITE + (p.url === '/' ? '/' : p.url) + '</loc></url>'; }).join('\n') + '\n</urlset>\n';
}
function robots() { return 'User-agent: *\nAllow: /\nDisallow: /dashboard\nDisallow: /api/\nSitemap: ' + SITE + '/sitemap.xml\n'; }

module.exports = {
  PAGES: PAGES, PUB: PUB, renderPage: renderPage, renderDashboard: renderDashboard, render404: render404, sitemap: sitemap, robots: robots,
  setDev: function (on) { state.dev = !!on; }
};
