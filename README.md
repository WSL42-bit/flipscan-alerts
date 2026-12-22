# FlipScan Alerts

Telegram meldingen van nieuwe advertenties op Marktplaats, Vinted en eBay. Met een website voor het abonnement en een dashboard voor de zoekopdrachten.

- Site: https://flipscanalerts.nl
- Bot: [@FlipScanAlertsBot](https://t.me/FlipScanAlertsBot)
- Dealskanaal: [@FlipScanDeals](https://t.me/FlipScanDeals)

## Waar staat wat

| Wil je weten | Lees |
| --- | --- |
| Hoe alles in elkaar zit | [docs/ARCHITECTUUR.md](docs/ARCHITECTUUR.md) |
| Hoe de site eruitziet en waar je iets aanpast | [docs/DESIGN.md](docs/DESIGN.md) |
| Hoe je een nieuwe versie live zet | [docs/LIVE-ZETTEN.md](docs/LIVE-ZETTEN.md) |
| Wat nog open staat | [docs/OPEN-PUNTEN.md](docs/OPEN-PUNTEN.md) |
| Afspraken voor wie eraan werkt (ook Claude) | [CLAUDE.md](CLAUDE.md) |

## Snel starten

Je hebt Node 20 of nieuwer nodig.

```bash
npm install
```

**De site bekijken**, zonder database, Stripe of Telegram:

```bash
npm run preview
```

Daarna staat hij op http://localhost:4010. Het dashboard draait daar op nepgegevens, zie [docs/DESIGN.md](docs/DESIGN.md).

**Testen:**

```bash
npm test
```

```bash
npm run test:db
```

De tweede draait dezelfde tests plus alles wat een echte database nodig heeft. Daarvoor moet PostgreSQL op je computer staan. Het script start zelf een tijdelijke database en ruimt die weer op.

**De echte server lokaal draaien:** kopieer `.env.example` naar `.env`, vul de waarden in en start met `DISABLE_JOBS=1`, zodat er geen echte meldingen uitgaan:

```bash
DISABLE_JOBS=1 node --env-file=.env index.js
```

## Mappen

```
index.js        start van de server
src/            de server: routes, worker, scrapers, betalingen, bot
public/         de site en het dashboard (html, css, js, lettertypes)
scripts/        preview, tests met database, losse hulpjes
test/           tests
docs/           documentatie
```

## Eerste keer opzetten (bot, Stripe, Railway)

Dit is al gedaan voor de live versie. Alleen nodig als je het opnieuw of ergens anders wilt neerzetten.

1. **Bot**: in Telegram bij @BotFather `/newbot`. Bewaar het token.
2. **Stripe**: één product met twee terugkerende prijzen (€4,99 per week, €14,99 per maand). De proefperiode van 2 dagen zet de code zelf. Zet het klantportaal aan, zodat klanten zelf kunnen opzeggen en wisselen.
3. **Railway**: nieuw project met een Postgres database. Zet de variabelen uit `.env.example` bij Variables.
4. **Stripe webhook**: eindpunt `https://JOUW-ADRES/stripe/webhook` met de events `checkout.session.completed`, `customer.subscription.updated` en `customer.subscription.deleted`. Zet het geheim (`whsec_...`) in `STRIPE_WEBHOOK_SECRET`.
5. **eBay**: sleutels van developer.ebay.com in `EBAY_CLIENT_ID` en `EBAY_CLIENT_SECRET`. Zonder die twee wordt eBay overgeslagen.

Geheimen horen alleen in Railway. Nooit in code of commits.
