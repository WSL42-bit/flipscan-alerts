// Eén publiek adres voor redirects in de browser, links van de bot, canonical, sitemap en robots.
// Volgorde: SITE_URL, anders BASE_URL (maar niet het technische Railway adres), anders het eigen domein.
var DEFAULT = 'https://flipscanalerts.nl';

function isRailwayHost(value) {
  try { return /\.up\.railway\.app$/i.test(new URL(value).hostname); } catch (e) { return false; }
}

function publicOrigin(env) {
  env = env || process.env;
  var value = env.SITE_URL || (env.BASE_URL && !isRailwayHost(env.BASE_URL) ? env.BASE_URL : null) || DEFAULT;
  var url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid public origin');
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('Public origin requires HTTPS');
  }
  return url.origin;
}
module.exports = publicOrigin;
