# FlipScan Alerts

Telegram-meldingen van nieuwe advertenties op Marktplaats, Vinted en eBay. Website voor abonnement en zoekopdrachten. Van Wapps (Wes Roelofs, KvK 93466285).

## Werkafspraken
- Communiceer in het Nederlands, kort en casual (WhatsApp-stijl).
- NOOIT em dashes, en dashes of streepjes als gedachtestreepje, ook niet in teksten op de site of in de bot.
- Claims op de site moeten kloppen: we checken elke 30 sec, melding "binnen een minuut", geen garanties die we niet meten.
- Nooit geheimen (Stripe, Telegram token, eBay keys) in code of commits. Die staan in Railway variables.
- Werk maar in één sessie tegelijk aan deze repo, anders overschrijven sessies elkaars werk.
- Op de site staan geen naam, mailadres of plaats. Contact loopt via de Telegram bot.
- Geen verzonnen reviews, cijfers of resultaten. Advertenties op de site zijn echt (uit /api/live-feed).

## Waar staat wat
| Onderwerp | Bestand |
| --- | --- |
| Opbouw van de server, database, betalen, inloggen | `docs/ARCHITECTUUR.md` |
| Ontwerp, kleuren, lettertypes, bestanden van de site | `docs/DESIGN.md` |
| Live zetten, controleren, terugdraaien, valkuilen | `docs/LIVE-ZETTEN.md` |
| Wat nog open staat en wat is opgelost | `docs/OPEN-PUNTEN.md` |
| Contentplan en videoscripts | Claude Docs: "FlipScan groeiplan: content en scripts" en "FlipScan: 7 videoconcepten met echte deals" |

## Stack en hosting
- Node/Express backend op Railway: project 75516097-a3f3-46a8-ac8b-a88068bcd18b, service `flipscan-alerts`, database `Postgres-KP-2`. Origin: https://flipscan-alerts-production.up.railway.app
- Domein https://flipscanalerts.nl via Cloudflare Worker `flipscan-alerts` die alles naar Railway proxyt (www gaat naar apex, /assets en /img 1 dag edge cache, CSS/JS hebben ?v=hash). De code van die Worker staat alleen in Cloudflare.
- Deploy: Railway rolt automatisch uit vanaf `main` op GitHub. Mergen of pushen naar `main` zet het dus binnen een paar minuten live. Een andere branch pushen doet niets. `railway up --service flipscan-alerts --detach` kan ook, maar is niet nodig.
- GitHub: `WSL42-bit/flipscan-alerts` (openbaar).
- Telegram bot @FlipScanAlertsBot, dealskanaal @FlipScanDeals (bot is admin). Beheerder: @WSR21 (env ADMIN_USERNAME).
- Stripe: weekprijs €4,99 (STRIPE_PRICE_WEEKLY), maandprijs €14,99 (STRIPE_PRICE_MONTHLY), proef 2 dagen. Founder prijs €9,99 bestaat (lookup_key flipscan_founder_month) maar staat UIT tot FOUNDER_ENABLED=1.

## Commando's
- `npm run preview`: site en dashboard bekijken op http://localhost:4010, zonder database. Dashboard toestanden via `/__preview?state=uit|geen|proef|actief|pauze|fout`.
- `npm test`: tests zonder database.
- `npm run test:db`: alle tests, met een tijdelijke echte PostgreSQL. Draai deze voor elke deploy.
- `DISABLE_JOBS=1 node --env-file=.env index.js`: de echte server lokaal, zonder scrapers en meldingen.

## Belangrijkste bestanden
- `index.js`: alleen opstarten (database, server, Telegram webhook, achtergrondtaken). Laden start niets, dat doet alleen `node index.js`.
- `src/app.js`: bouwt de Express app. `src/routes/`: `pages.js` (site, login), `api.js` (dashboard API, checkout, live-feed, status), `bot.js` (Telegram: /start /login /zoekopdrachten /pauze /hervat, admin: /admin /stats /video), `stripe.js` (webhook).
- `src/searches.js`: zoekopdrachten controleren en opslaan (tot 25 zoekopdrachten, 15 termen, 20 uitsluitwoorden; limieten in `src/config.js`).
- `src/worker.js`: checkt zoekopdrachten (interval 30/60/90 sec naar aantal termen) en levert meldingen af via een wachtrij in `alert_seen` (opnieuw proberen bij fouten, tot 6 keer of een uur).
- `src/matching.js`: past een advertentie? Alle woorden in de titel, uitsluitwoorden, rommelfilter (hoesjes, onderdelen, defect, ruil), versheid (plaatsing < 90 min als het platform dat meegeeft), staat, levering, vaste prijs, stille uren.
- `src/scrapers/`: marktplaats (lrp api, geen Topadvertenties/Admarkt), vinted (svc-catalogue + token, geen promoted), ebay (Browse API, alleen EU, geen "for parts").
- `src/platforms.js` + `src/scrapers/guard.js`: bewaker om elke scraper. Pauzeert een platform dat blokkeert (eerst een minuut, oplopend tot een half uur, steeds met één proefverzoek), verdeelt de eBay daglimiet (4.500, of `EBAY_DAILY_CALLS`) eerlijk over de zoektermen, en stuurt de beheerder een bericht bij een storing van een half uur. Stand per platform op `/api/status`.
- `src/livefeed.js`: echte deals voor de site via /api/live-feed + mediaan vraagprijs per zoekterm.
- `src/growth.js`: dagrapport 09:00 + /stats, bronmeting, planner voor het dealskanaal (`src/channel.js`, elke 40 min 08:00 tot 23:00). Founder en referral logica staat erin maar is bewust NIET gekoppeld aan de checkout.
- `src/metrics.js`: meet checks en levertijd van het laatste uur, te zien in /stats.
- `src/video.js`: dagelijkse deal-video 1080x1920 met echte advertentiefoto's, om 08:30 naar de beheerder, of /video.
- `src/render.js` + `public/`: site (home, hoe-het-werkt, prijzen, academy, voorwaarden, dashboard). Geen bouwstap. Nieuwe pagina = html in `public/` + regel in `PAGES` in `src/render.js`.
- `public/assets/`: `site.css` (overal), `home.css`, `pages.css`, `dashboard.css`, `site.js`, `live.js`, `home.js`, `dashboard.js`, lettertypes in `fonts/`.

## Regels voor code
- Geen scripts in de html zelf (CSP staat alleen `/assets` toe). Geen externe lettertypes of scripts. Enige uitzondering in de CSP: het meetscript dat Cloudflare zelf aan elke pagina toevoegt (Web Analytics, zonder cookies).
- Bestanden onder de 500 regels, gesplitst per taak. Commentaar in het Nederlands, kort.
- Wijzig je iets aan zoeken, meldingen of betalen: test erbij, en `npm run test:db` moet groen zijn.
- Wijzig je de site: bekijk hem op 375, 768 en 1440 breed en loop de bediening echt door.
- `db.init()` mag alleen toevoegen (tabellen, kolommen), nooit iets weggooien.

## Status (22 dec 2026)
- Live sinds 22 dec: nieuwe site en dashboard, server in `src/`, wachtrij voor meldingen, idempotente Stripe webhook, beveiligingsheaders, meting in /stats, bewaker per platform.
- Bewust uit: founder prijs en referral beloning (zie `docs/OPEN-PUNTEN.md` punt 4 en 5). FOUNDER_ENABLED niet op 1 zetten.
- Open: Vinted geeft de Railway server HTTP 403 (zie `docs/OPEN-PUNTEN.md` punt 1). eBay loopt weer zodra de daglimiet is ververst, daarna houdt de bewaker hem eronder (punt 2).

## Marketing (doel: 100 betalende abonnees)
- Focus: TikTok en Instagram Reels. Dagelijkse automatische deal-video + 2x per week eigen flip-content met gezicht.
- Bronnen meten met ?utm_source=tiktok / instagram / facebook, affiliates via ?ref=CODE. Resultaat in /stats.
- Geen automatische posts in groepen of op Reddit van anderen (spam, bans). Wel: groepen met toestemming van de admin, eigen community, waardevolle Reddit posts.
- Contentplan en scripts staan in het Claude Docs document "FlipScan groeiplan: content en scripts".
