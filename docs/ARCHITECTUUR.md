# Hoe FlipScan Alerts in elkaar zit

Eén Node server doet alles: de website, het dashboard, de Telegram bot, de betalingen en het zoeken naar nieuwe advertenties.

## De route van een melding

```
1. Gebruiker maakt een zoekopdracht        dashboard -> /api/searches -> src/searches.js -> database
2. Worker checkt de zoekopdracht           src/worker.js, elke 30, 60 of 90 seconden
3. Scrapers halen nieuwe advertenties op   src/scrapers/ (marktplaats, vinted, ebay)
4. Filteren                                src/matching.js (woorden, uitsluiten, rommel, versheid, staat, levering)
5. In de wachtrij                          tabel alert_seen, met pending = true
6. Versturen                               src/telegram.js, daarna pending = false
```

Een melding gaat pas van de wachtrij af als Telegram hem heeft geaccepteerd. Lukt het versturen niet, of herstart de server, dan komt hij later opnieuw, met een steeds langere wachttijd. Na 6 pogingen of een uur vervalt hij: dan is het geen nieuws meer. Het gevolg: een melding raakt niet stil kwijt, maar kan in een zeldzaam geval dubbel aankomen.

Er gaan maximaal 8 meldingen per zoekopdracht per ronde uit. De rest wacht in de rij en volgt binnen enkele seconden. Tijdens stille uren wordt wel bijgehouden wat er verschijnt, maar niets gestuurd, ook niet achteraf.

De eerste check van een nieuwe zoekopdracht stuurt niets. Die onthoudt alleen wat er al online staat. Alles wat daarna verschijnt, is nieuw. Verander je wat een zoekopdracht zoekt (termen, prijs, filters), dan begint hij op dezelfde manier opnieuw. Alleen de naam of de stille uren aanpassen doet dat niet.

Is een zoekopdracht langer dan 15 minuten niet gecheckt (bijvoorbeeld na een storing), dan melden we alleen advertenties waarvan het platform zelf zegt dat ze net geplaatst zijn. Zo komt er geen golf oude meldingen.

## Mappen

```
index.js              start: database, server, Telegram webhook, achtergrondtaken
src/
  app.js              bouwt de Express app (beveiligingsheaders, routes, foutafhandeling)
  routes/
    pages.js          site, dashboard, sitemap, robots, inloggen en uitloggen, /health
    api.js            /api/me, /api/searches, /api/pause, /api/checkout, /api/portal, /api/live-feed, /api/status, /api/founder
    bot.js            /tg/webhook: commando's van de Telegram bot
    stripe.js         /stripe/webhook: betalingen verwerken
    util.js           kleine hulpjes voor de routes
  config.js           prijzen, proefperiode, limieten (25 zoekopdrachten, 15 termen, 20 uitsluitwoorden)
  origin.js           het publieke adres (SITE_URL), voor alle links
  db.js               databaseverbinding en tabellen
  auth.js             inloglinks en de sessiecookie (ondertekend met SESSION_SECRET)
  telegram.js         al het verkeer naar Telegram
  searches.js         zoekopdrachten controleren en opslaan
  matching.js         past een advertentie bij een zoekopdracht?
  worker.js           zoekopdrachten checken en meldingen afleveren
  metrics.js          meet hoe vaak we checken en hoe snel een melding aankomt (laatste uur)
  scrapers/           marktplaats.js, vinted.js, ebay.js, guard.js (bewaker: pauze bij blokkade, daglimiet)
  platforms.js        de drie scrapers met hun bewaker, stand per platform, bericht aan de beheerder bij storing
  livefeed.js         echte advertenties voor de homepage en het dealskanaal
  growth.js           bronmeting, dagrapport, /stats, founder en vriendenactie (die laatste twee staan uit)
  channel.js          berichten voor het dealskanaal @FlipScanDeals
  video.js            dagelijkse deal-video voor de beheerder
  render.js           bouwt de pagina's uit public/
public/               de site zelf, zie docs/DESIGN.md
scripts/
  preview.js          site bekijken zonder database (npm run preview)
  test-db.sh          tests met een tijdelijke echte database (npm run test:db)
  tiktok-video.js     de deal-video los maken, buiten de server om
  og.html             bron van de deelafbeelding
test/                 tests
docs/                 deze documentatie
```

## Wat draait er op de achtergrond

| Taak | Bestand | Wanneer |
| --- | --- | --- |
| Zoekopdrachten checken en meldingen sturen | `worker.js` | doorlopend |
| Advertenties voor de homepage verversen | `livefeed.js` | elke paar minuten |
| Dealskanaal vullen | `growth.js` en `channel.js` | elke 40 minuten, 08:00 tot 23:00 |
| Dagrapport naar de beheerder | `growth.js` | 09:00 |
| Deal-video naar de beheerder | `video.js` | 08:30 |
| Oude gegevens opruimen | `db.js` | elke 6 uur |

Met `DISABLE_JOBS=1` start alleen de website en de API. Handig om lokaal te testen zonder dat er echte meldingen uitgaan.

## Database

| Tabel | Inhoud |
| --- | --- |
| `alert_users` | Telegram gebruikers: abonnement, pauze, Stripe klantnummer, bron |
| `alert_searches` | zoekopdrachten met alle filters |
| `alert_seen` | advertenties die al gezien zijn, en de wachtrij van meldingen (pending) |
| `alert_platform_state` | per zoekopdracht en platform: is de eerste stille check gedaan |
| `stripe_events` | verwerkte betaalmeldingen, zodat geen enkele twee keer telt |
| `channel_posts` | wat al in het dealskanaal is gezet |
| `growth_kv` | losse instellingen van de groeifuncties |
| `schema_migrations` | welke eenmalige correcties al zijn uitgevoerd |

`db.init()` draait bij elke start en voegt alleen toe wat ontbreekt. Het gooit nooit iets weg. Eenmalige correcties van bestaande gegevens staan in `MIGRATIONS` in `src/db.js` en lopen één keer, bijgehouden in `schema_migrations`.

## Inloggen

Er zijn geen wachtwoorden. De bot stuurt een knop met een ondertekende link (15 minuten geldig). Die zet een cookie die 30 dagen geldig is. De cookie is alleen leesbaar voor de server (HttpOnly), gaat alleen over https en bevat alleen het Telegram nummer van de gebruiker en een einddatum.

## Betalen

Stripe regelt de betaling zelf. Wij maken een betaalpagina aan (`/api/checkout`) en Stripe meldt het resultaat bij `/stripe/webhook`. Daar gelden vier regels, die bovenaan `src/routes/stripe.js` staan:

1. Elke melding van Stripe wordt precies één keer verwerkt, ook als Stripe hem dubbel stuurt.
2. Vastleggen en de gebruiker bijwerken gebeurt in één stap. Gaat er iets mis, dan krijgt Stripe een foutcode en probeert het later opnieuw.
3. De status van het abonnement halen we altijd vers op bij Stripe. Meldingen kunnen in de verkeerde volgorde binnenkomen.
4. Het Telegram bericht naar de klant gaat pas weg nadat alles is opgeslagen.

Prijzen: week €4,99, maand €14,99, de eerste 2 dagen gratis (één keer per Telegram account).

## Wat de platforms wel en niet geven

| | Marktplaats | Vinted | eBay |
| --- | --- | --- | --- |
| Bron | zoek-API van de site | catalogus-API met anoniem token | officiële Browse API |
| Sleutels nodig | nee | nee | ja (`EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`) |
| Overgeslagen | Topadvertenties, Admarkt | gepromote items | buiten de EU, "voor onderdelen" |
| Afstand filteren | ja | nee | nee |

Marktplaats en Vinted hebben geen officiële koppeling voor dit soort gebruik. Als zij iets veranderen, kan een scraper stoppen met werken. Dat zie je in de logs van Railway en in `/stats`.

## Beveiliging in het kort

- Elke pagina krijgt headers mee die inladen in een frame en scripts van buiten blokkeren.
- De Telegram webhook accepteert alleen verzoeken met het geheime kenmerk dat we zelf bij Telegram hebben ingesteld.
- De Stripe webhook controleert de handtekening van Stripe.
- Een gebruiker kan alleen zijn eigen zoekopdrachten zien en wijzigen. Dat wordt gecontroleerd in dezelfde stap als het wijzigen zelf.
- Geheimen staan alleen in de variabelen van Railway.
