# Ontwerp van de site en het dashboard

Hoe de site eruitziet, waarom, en waar je iets aanpast. Laatste grote ronde: december 2026.

## Idee

FlipScan is een scanner die jou als eerste laat zijn. Dat is op elke pagina te zien en te bedienen, in plaats van het alleen te beweren:

- **Homepage, boven de vouw**: een zoekconsole die zichzelf intypt en echte advertenties uit onze laatste check laat zien. De bezoeker kan er zelf in typen. Ernaast een wand met echte advertenties waar een scanlijn overheen loopt.
- **De race**: één advertentie, twee kopers op een tijdlijn. Met en zonder melding.
- **Filters**: elk filter is een klein werkend plaatje (prijsbalk, klok, afstandscirkels, doorgestreepte rommel), plus een telefoon met meldingen in het echte Telegram formaat.
- **Dashboard**: zelfde vormtaal, maar rustig. Het is gereedschap, geen reclame.

Geen verzonnen reviews, cijfers of resultaten. Alle advertenties op de site zijn echt en komen uit `/api/live-feed`.

## Kleuren

Staan als variabelen bovenaan `public/assets/site.css`.

| Naam | Waarde | Waarvoor |
| --- | --- | --- |
| deep | `#086288` | hoofdkleur, kop, knoppen |
| steel | `#4D8DBA` | accenten op donker |
| sky | `#97D7FF` | belangrijkste knop, lichte accenten |
| cream | `#FFEFC4` | warme vlakken |
| paper | `#FFF8E9` | achtergrond |
| ink | `#0B2A3A` | tekst, donkere vlakken |
| Marktplaats | `#E9741B` | platformstip |
| Vinted | `#09B1BA` | platformstip |
| eBay | `#E53238` | platformstip |

Vlakken zijn effen, met een fijn stippenpatroon op de blauwe en donkere delen. Geen kleurverlopen, geen glaseffecten.

## Lettertypes

- **Geist Mono**: koppen, labels, cijfers, knoppen. Past bij "scanner" en bij prijzen.
- **Geist**: lopende tekst.

Beide staan als bestand in `public/assets/fonts/` (vrije licentie, zie `OFL-Geist.txt`). Er wordt niets van Google of een ander extern adres geladen.

**Apercu Mono Pro** is het merklettertype maar kost een licentie. Zet je de bestanden in `public/assets/fonts/` (namen in `LEESMIJ.txt` daar), dan laadt de site vanzelf `assets/apercu.css` en vervangt het de Geist Mono. Zonder die bestanden verandert er niks.

## Bestanden

De site heeft geen bouwstap. `src/render.js` plakt per pagina de kop en voet (`public/partials/`) om de inhoud heen en zet een versienummer achter elke CSS en JS, zodat browsers na een update meteen de nieuwe versie laden.

| Bestand | Wat erin staat |
| --- | --- |
| `public/assets/site.css` | kleuren, typografie, knoppen, kop, voet, gedeelde onderdelen. Op elke pagina |
| `public/assets/home.css` | alleen de homepage: console, wand, race, filters, calculator |
| `public/assets/pages.css` | hoe het werkt, prijzen, academy, voorwaarden, 404 |
| `public/assets/dashboard.css` | het dashboard |
| `public/assets/site.js` | menu, bron onthouden (`?ref=`, `?utm_source=`), inschuiven bij scrollen, vaste knop op mobiel |
| `public/assets/live.js` | alles met echte advertenties op de homepage: wand, console, raster, telefoon |
| `public/assets/home.js` | calculator en de race |
| `public/assets/dashboard.js` | het hele dashboard |
| `public/*.html`, `public/academy/*.html` | de inhoud per pagina (alleen het middenstuk) |
| `public/partials/header.html`, `footer.html` | kop en voet van elke pagina |
| `scripts/og.html` | bron van de deelafbeelding `public/img/og.jpg` |

Een nieuwe pagina: html bestand in `public/`, en een regel in de lijst `PAGES` in `src/render.js` (adres, titel, omschrijving, welke CSS en JS).

In de html kun je `{{BOT}}` (naam van de bot), `{{BELL}}` (het bel-logo) en `{{YEAR}}` gebruiken.

## Regels die we aanhouden

- Tekst: Nederlands, kort, geen em dashes, en dashes of streepjes als gedachtestreepje.
- Claims moeten kloppen met wat de code doet: check elke 30 seconden (60 of 90 bij veel zoektermen), melding binnen een minuut, geen garanties die we niet meten.
- Geen scripts in de html zelf. De server stuurt een beveiligingsregel mee (CSP) die alleen scripts uit `/assets` toestaat.
- Alles werkt zonder JavaScript leesbaar: inhoud is standaard zichtbaar, animatie komt er alleen bovenop.
- Wie "minder beweging" aan heeft staan in het besturingssysteem, krijgt geen animaties.
- Bestanden blijven onder de 500 regels, gesplitst per taak.
- Founder prijs en vriendenactie staan niet op de site zolang ze niet echt werken (zie `docs/OPEN-PUNTEN.md`).

## Bekijken en testen

```bash
npm run preview
```

Opent de site op http://localhost:4010 zonder database, Stripe of Telegram. Het dashboard draait daar op nepgegevens. Met deze adressen wissel je van situatie:

| Adres | Situatie |
| --- | --- |
| `/__preview?state=proef` | abonnee per week, zoekopdrachten aan |
| `/__preview?state=actief` | abonnee per maand |
| `/__preview?state=pauze` | alles op pauze |
| `/__preview?state=geen` | ingelogd, geen abonnement |
| `/__preview?state=uit` | niet ingelogd |
| `/__preview?state=fout` | server geeft een fout |

De advertenties in de preview komen van de echte site. Zonder internet blijven die vakken leeg en verbergt de pagina ze netjes.

Na een wijziging altijd kijken op telefoonbreedte (375), tablet (768) en desktop (1440), en de bediening echt doorlopen: typen in de console, tabs, calculator, menu, en in het dashboard een zoekopdracht maken, wijzigen, uitzetten en verwijderen.
