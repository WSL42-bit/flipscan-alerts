# Live zetten

Wat er moet gebeuren om een nieuwe versie online te krijgen, en wat je daarna controleert.

## Hoe het in elkaar zit

```
bezoeker -> flipscanalerts.nl (Cloudflare Worker "flipscan-alerts")
         -> flipscan-alerts-production.up.railway.app (Railway, Node)
         -> Postgres-KP-2 (Railway database)
```

- **Railway**: project `75516097-a3f3-46a8-ac8b-a88068bcd18b`, service `flipscan-alerts`, database `Postgres-KP-2`. Bouwt met de `Dockerfile` (Node, ffmpeg en Chromium voor de dagelijkse video).
- **Cloudflare**: de Worker stuurt alles door naar Railway, zet www om naar het hoofddomein en bewaart `/assets` en `/img` een dag aan de rand. De code van die Worker staat **alleen in Cloudflare**, niet in deze repo.
- **GitHub**: `WSL42-bit/flipscan-alerts`. Railway is gekoppeld aan de branch `main`: elke merge of push naar `main` wordt automatisch gebouwd en live gezet (meestal binnen twee minuten). Andere branches doen niets.

## Stappen

1. Tests draaien:
   ```bash
   npm test
   ```
   ```bash
   npm run test:db
   ```
   De tweede start zelf een tijdelijke database en test daarmee de zoekopdrachten, de wachtrij van meldingen en de betalingen. Beide moeten groen zijn.

2. De site lokaal bekijken:
   ```bash
   npm run preview
   ```

3. Variabelen in Railway nalopen (Variables van de service). Zie `.env.example` voor de volledige lijst. Let op deze:

   | Variabele | Moet zijn |
   | --- | --- |
   | `SITE_URL` | `https://flipscanalerts.nl` (staat hij er niet, dan kiest de server dit adres zelf, maar zet hem er voor de duidelijkheid bij) |
   | `FOUNDER_ENABLED` | niet gezet of `0` (zie hieronder) |
   | `SESSION_SECRET` | gezet, lang en willekeurig |
   | `STRIPE_WEBHOOK_SECRET` | gezet |

4. Live zetten: merge je werk naar `main` op GitHub (via een pull request). Railway bouwt en start de nieuwe versie dan zelf. Op GitHub zie je bij de commit een vinkje zodra het gelukt is. Mislukt het bouwen, dan blijft de vorige versie gewoon draaien.

   Het kan ook met de hand vanaf je computer, maar dat is niet nodig:
   ```bash
   railway up --service flipscan-alerts --detach
   ```
   Bij het opstarten werkt de server de database zelf bij. Er worden alleen tabellen en kolommen toegevoegd, er wordt niets weggegooid. De eerste keer lopen er twee eenmalige correcties (in de log te zien als `[db] migratie uitgevoerd`). Die zorgen dat bestaande zoekopdrachten na deze update geen golf oude meldingen sturen.

5. Controleren (zie de lijst hieronder).

## Controleren na het live zetten

- https://flipscanalerts.nl/health geeft `{"ok":true}`.
- https://flipscanalerts.nl/api/status laat per platform zien of het werkt (`ok`), of het op pauze staat en wat de laatste fout was. Bij eBay staat er ook hoe vaak een zoekterm aan de beurt komt (`everySec`).
- https://flipscanalerts.nl/robots.txt noemt `https://flipscanalerts.nl/sitemap.xml` (niet het Railway adres).
- Homepage: de console typt, er staan echte advertenties, geen lege vakken.
- Stuur `/login` naar de bot, open het dashboard, maak een zoekopdracht en zet hem uit en aan.
- Stuur `/stats` naar de bot (alleen de beheerder): geeft cijfers terug.
- In de logs van Railway: geen herhaalde fouten van de scrapers of van Telegram.

Ziet de site er na een update nog oud uit, dan heeft Cloudflare de oude bestanden nog. CSS en JS hebben een versienummer en verversen vanzelf. Voor `/img/og.jpg` kun je in Cloudflare de cache legen.

## Terugdraaien

Twee manieren. Op GitHub: draai de merge terug (Revert op de pull request, en die revert mergen), Railway zet de vorige versie dan zelf weer live. Of in Railway: Deployments, kies de vorige geslaagde versie, Redeploy. De database hoeft niet terug: nieuwe kolommen storen oude code niet.

## Valkuilen

- **`FOUNDER_ENABLED=1` nog niet aanzetten.** De site laat dan de founder prijs van €9,99 zien, maar de betaling daarvoor is bewust nog niet gekoppeld. Bezoekers zien dan een prijs die ze niet kunnen krijgen. Eerst de punten in `docs/OPEN-PUNTEN.md` afmaken.
- **Stripe webhook**: het eindpunt in Stripe luistert nu naar `checkout.session.completed` en naar wijzigen en stoppen van een abonnement. Je mag `customer.subscription.created` erbij aanzetten, de code kan ermee omgaan, maar het hoeft niet. Voor de vriendenactie zijn ook de factuurmeldingen (`invoice.paid`) nodig. Zet die pas aan als die actie echt live gaat.
- **Eén sessie tegelijk**: werk niet met twee Claude sessies of vanaf twee computers tegelijk in deze repo. `railway up` zet de map live zoals hij op dat moment op die computer staat, ook als die achterloopt op GitHub. Eerst `git pull`, dan pas live zetten.
- **Geheimen** staan alleen in Railway. Nooit in code, commits of chat.
- **De repo op GitHub is openbaar.** Er staan geen geheimen in, maar iedereen kan de code lezen. Wil je dat niet, zet hem in GitHub op privé (Settings, onderaan).
