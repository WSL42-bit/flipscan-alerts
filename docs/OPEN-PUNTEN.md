# Open punten

Wat er nog moet gebeuren, in volgorde van belang. Bijgewerkt: 22 december 2026.

Dit vervangt de oude map `docs/agent-work`. Wat daar als bevinding stond en nu is opgelost, staat onderaan.

## Eerst doen

### 1. Vinted blokkeert de server
Gemeten op 22 december via `/api/status`: Vinted geeft de server `HTTP 403`. Dezelfde code werkt vanaf een ander adres wel, dus het ligt aan het adres van Railway, niet aan de scraper. Klanten met een Vinted zoekopdracht krijgen daar nu niets van.

Wat er nu gebeurt: de server stopt met doorvragen zodra Vinted blokkeert en probeert het hooguit elk half uur opnieuw (`src/scrapers/guard.js`). Blijven doorvragen maakt zo'n blokkade alleen langer. De beheerder krijgt een Telegram bericht als een platform een half uur plat ligt en als het weer werkt, en het dashboard zegt het eerlijk tegen de klant.

Komt Vinted niet vanzelf terug, dan zijn er drie keuzes:
- De server via een ander uitgaand adres laten bellen (een betaalde proxy, of een andere hoster). Dat kost geld en is geen garantie.
- Vinted tijdelijk van de site halen tot het werkt, zodat de belofte klopt.
- Het zo laten en af en toe op `/api/status` kijken.

### 2. eBay: hogere daglimiet aanvragen
eBay staat een app standaard 5.000 zoekverzoeken per dag toe. Elke 30 seconden per zoekterm is 2.880 per dag, dus met twee zoektermen was de limiet halverwege de dag al op en gaf eBay de rest van de dag `HTTP 429`.

Wat er nu gebeurt: de server verdeelt 4.500 verzoeken per dag eerlijk over alle zoektermen. Met één term is dat nog steeds elke 30 seconden. Met tien termen komt elke term ongeveer elke 3,5 minuut aan de beurt. `/stats` laat het tempo zien, en op de site staat dat we op eBay minder vaak checken.

Wil je eBay sneller: vraag bij eBay een hogere limiet aan (developer.ebay.com, je app, "Application Growth Check"). Krijg je die, zet dan in Railway `EBAY_DAILY_CALLS` op iets onder de nieuwe limiet.

### 3. Voorwaarden nalezen
De tekst op `/voorwaarden` is herschreven. Twee dingen zijn inhoudelijk anders dan voorheen:
- Klachten gaan via de Telegram bot (er stond "mail ons", maar er staat nergens een mailadres op de site).
- Bij privacy staat nu dat we een inlogcookie gebruiken, onthouden via welke link iemand binnenkwam en bezoeken anoniem tellen (Cloudflare Web Analytics, zonder cookies).

Lees dit zelf na of laat het nalezen. Het is geen juridisch advies.

## Bewust nog niet aan

### 4. Founder prijs (€9,99 voor de eerste 100)
Staat uit en moet uit blijven (`FOUNDER_ENABLED` niet op 1) tot dit is opgelost:
- De betaalpagina gebruikt de founder prijs nog niet. De site zou hem wel laten zien.
- Er wordt geen plek gereserveerd tijdens het afrekenen. Rekenen twee mensen tegelijk af voor plek 100, dan krijgen ze hem allebei.
- Wie founder was en opzegt of naar week wisselt, blijft als founder geteld.

### 5. Vriendenactie (iemand uitnodigen, tegoed krijgen)
Wie via een uitnodigingslink binnenkomt (`?ref=CODE` op de site of `?start=ref_CODE` bij de bot) wordt vastgelegd en is te zien in `/stats`. De rest staat uit:
- Er is geen commando in de bot waarmee een gebruiker zijn eigen link krijgt.
- De code voor de beloning staat in `src/growth.js`, maar wordt nergens aangeroepen.

Voordat dit aan kan:
- De beloning moet pas komen na een echte betaalde factuur. Nu kijkt de code alleen of het abonnement actief is geworden. Een abonnement dat actief wordt met een kortingscode van 100% telt dan ook mee, zonder dat er iets betaald is.
- Daarvoor moet Stripe ook factuurmeldingen sturen (`invoice.paid` toevoegen aan het webhook eindpunt in Stripe).
- De beloning mag maar één keer worden gegeven, ook als Stripe dezelfde melding twee keer stuurt.

Op de site en in de veelgestelde vragen staat hier daarom niets meer over.

## Verbeteren als er tijd is

### 6. Pakketten bijwerken
`npm audit` meldt 10 kwetsbaarheden, allemaal in de keten van Puppeteer (de ingebouwde browser voor Vinted en de video). Die browser opent alleen adressen die we zelf kiezen, dus het risico is klein. Oplossen betekent naar Puppeteer 26, en dat is een grotere stap die apart getest moet worden (Vinted token ophalen en de video).

### 7. Snelheid echt meten bij meer klanten
`/stats` laat nu zien wat we het laatste uur haalden: hoe vaak we checkten, de tijd tussen twee checks van dezelfde zoekopdracht en de tijd van plaatsing tot melding. De worker checkt 3 zoekopdrachten tegelijk en hooguit 50 per ronde van 15 seconden. Bij veel abonnees met veel zoekopdrachten loopt de tijd tussen checks op. Houd die regel in de gaten voordat je "elke 30 seconden" groter gaat adverteren.

### 8. Cloudflare Worker in de repo zetten
De code van de Worker die het domein doorstuurt staat alleen in Cloudflare. Valt die weg, dan moet hij uit het hoofd opnieuw gemaakt worden. Kopieer hem een keer naar deze repo (bijvoorbeeld `infra/cloudflare-worker.js`).

### 9. Reservekopie van de database
Er is geen vastgelegde reservekopie van `Postgres-KP-2`. Zet in Railway back-ups aan voor de database, of maak er handmatig één voor een grote wijziging.

### 10. Lettertype Apercu Mono Pro
Optioneel. De site gebruikt nu Geist Mono, dat vrij is. Wil je het merklettertype, koop dan de weblicentie en zet de bestanden neer. Zie `public/assets/fonts/LEESMIJ.txt`.

## Opgelost in deze ronde

Uit de lijst van 28 oktober:

| Bevinding | Nu |
| --- | --- |
| Een zoekopdracht wijzigen kon de geschiedenis van iemand anders wissen | Eigenaar wordt eerst gecontroleerd, in dezelfde stap. Getest |
| Betaalwebhook gaf Stripe "gelukt" terug terwijl het verwerken mislukte | Bij een fout wordt alles teruggedraaid en probeert Stripe het opnieuw. Dubbele meldingen tellen één keer. Getest |
| Bij meer dan 8 nieuwe advertenties tegelijk raakte de rest kwijt | Alles gaat in een wachtrij en wordt in delen verstuurd. Getest |
| Mislukte Telegram berichten werden nooit opnieuw geprobeerd | Opnieuw proberen met oplopende wachttijd (tot 6 keer of een uur), ook na een herstart. Getest |
| "Elke 30 seconden" werd niet gemeten | Wordt gemeten en staat in `/stats` |
| Links, sitemap en robots wezen naar het Railway adres | Eén publiek adres via `SITE_URL`. Het Railway adres wordt nooit meer per ongeluk gebruikt |
| De server laden startte meteen database en taken, waardoor testen niet kon | Laden start niets meer. 76 tests, ook met echte database |

Verder: beveiligingsheaders op elke pagina, bestanden slim gecachet, nette foutpagina's, de server sluit netjes af bij een update, en het filter voor de advertenties op de homepage is strenger (geen spelmunten, accounts of losse accessoires meer).

De founder en vriendenactie (punten 4 en 5) zijn bewust niet aangeraakt.

## Gedrag dat anders is dan voorheen

Klein, maar goed om te weten als een klant ernaar vraagt:

- Heeft een zoekopdracht een prijsfilter en staat er bij een advertentie geen prijs (bieden, "zie omschrijving"), dan komt er geen melding.
- Een maximumprijs van €0 betekent nu "alleen gratis". Bestaande zoekopdrachten met 0 zijn omgezet naar "geen maximum", zodat daar niets verandert.
- Na een storing van meer dan 15 minuten melden we alleen advertenties die aantoonbaar net geplaatst zijn.
- Na het afrekenen gaan maximaal 25 bewaarde zoekopdrachten weer aan.
- "Je abonnement is gestopt" wordt alleen gestuurd als iemand echt van betaald naar gestopt gaat, niet bij elke melding van Stripe.
- "Onder gem." op de site en in de video wordt alleen nog berekend voor producten die goed te vergelijken zijn. Er zijn daardoor minder advertenties met dat label, maar het klopt vaker.
