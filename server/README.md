# Alraune Sync – Selbsthosten in fünf Minuten

Der Sync-Server gleicht Projekte, Threads und Chats zwischen deinen Alraune-Geräten ab und ermöglicht
geteilte Bereiche. Alles wird **in der App verschlüsselt**, bevor es den Rechner verlässt. Der Server
speichert nur verschlossene Hüllen und kann sie nicht öffnen.

Lizenz: AGPL-3.0 (siehe `LICENSE`). Das gemeinsame Protokoll-Paket `packages/protocol` steht unter Apache 2.0.

> **Noch nicht extern geprüft.** Weder der Server noch die Verschlüsselung wurden bisher von Dritten
> begutachtet. Nutze ihn bewusst und halte Sicherungen bereit.

## 1. Starten (SQLite, ohne weitere Dienste)

Voraussetzung: Docker mit `docker compose`. Im Repo:

```sh
cd server
# Mailversand festlegen (siehe Abschnitt 3) – ohne Angabe ist er im Container aus
MAIL_MODE=smtp SMTP_URL=smtp://user:pass@mail.example.org:587 docker compose up -d --build
curl http://127.0.0.1:8787/v1/info
# {"name":"Alraune Sync","protocol":1,"hosted":false,"auth":["email"]}
```

Zum Ausprobieren auf dem eigenen Rechner (Code landet im Log, nur für dich allein):

```sh
MAIL_MODE=log docker compose up -d --build
docker compose logs sync | grep Anmeldecode
```

Der Port ist nur an `127.0.0.1` gebunden. Für den Zugriff von anderen Geräten gehört ein Reverse-Proxy
mit TLS davor (z. B. nginx oder Caddy), der `/v1/live` als WebSocket durchreicht. Dann **`TRUST_PROXY=1`**
setzen (eine Proxy-Stufe), damit Rate-Limits die echte Adresse aus `X-Forwarded-For` sehen. Alternativ die
Adressen des Proxys angeben, z. B. `TRUST_PROXY=172.17.0.1` oder `TRUST_PROXY=10.0.0.0/8,127.0.0.1`.
`TRUST_PROXY=true` wird abgelehnt (der Server startet nicht): damit könnte jeder Client seine Adresse fälschen.
Die Stufenzahl vertraut der direkten Gegenstelle – der Server darf dann nur über den Proxy erreichbar sein
(wie mit der Port-Bindung an `127.0.0.1` oben).

## 2. In Alraune eintragen

Einstellungen → Teilen → Server-Adresse: `https://sync.example.org` (lokal: `http://127.0.0.1:8787`).
Anmelden mit deiner E-Mail-Adresse; du bekommst einen achtstelligen Code.

## 3. Anmeldecodes: Mail-Modus

| `MAIL_MODE` | Verhalten |
|---|---|
| `smtp` | Versand über `SMTP_URL`, z. B. `smtp://user:pass@mail.example.org:587` oder ein lokaler Mail-Fänger wie Mailpit (`smtp://mailpit:1025`). Absender: `MAIL_FROM`. Standard, wenn `SMTP_URL` gesetzt ist. |
| `log` | Der Code steht im Server-Log: `docker compose logs sync \| grep Anmeldecode`. Gut für Entwicklung oder dich allein, **nicht** für mehrere Personen. Mit `HOSTED=true` verweigert der Server den Start. |
| `off` | Kein Versand, Anmeldung nicht möglich. |

Ohne `MAIL_MODE` und ohne `SMTP_URL` gilt: mit `NODE_ENV=production` (so im Docker-Image) oder `HOSTED=true` ist der
Versand **aus** – der Server warnt beim Start deutlich. Sonst (lokal mit `npm run dev`) gilt `log`.

**Wer darf sich anmelden?** `ALLOWED_EMAILS` begrenzt die Anmeldung auf einzelne Adressen und/oder ganze Domains,
kommagetrennt: `ALLOWED_EMAILS=anna@example.org,@firma.de`. Leer = alle. Nicht zugelassene Adressen bekommen
dieselbe Antwort wie zugelassene (niemand kann so erfragen, wer zugelassen ist), es wird aber nichts verschickt.
Bereits bestehende Sitzungen bleiben gültig, wenn eine Adresse später aus der Liste fällt.

Codes gelten 15 Minuten, nach 5 Fehlversuchen ist der Code verbraucht. Gespeichert wird nur ein Hash.
Setze `AUTH_PEPPER` auf einen festen Zufallswert (`openssl rand -hex 32`), sonst verfallen offene Codes beim Neustart.

## 4. Postgres statt SQLite

SQLite reicht für eine Person oder ein kleines Team. Für mehr:

```sh
cd server
export POSTGRES_PASSWORD=$(openssl rand -hex 24)   # z. B. in einer .env-Datei neben docker-compose.yml festhalten
DATABASE_URL=postgres://alraune:$POSTGRES_PASSWORD@postgres:5432/alraune \
docker compose --profile postgres up -d --build
```

Ein Standard-Passwort gibt es nicht: ohne `POSTGRES_PASSWORD` verweigert das Postgres-Image die Einrichtung.
(Compose erzwingt es bewusst nicht per `${…:?}`, weil es die Variable dann auch beim reinen SQLite-Start verlangen würde.)
Für den Betrieb die Port-Freigabe des Postgres-Dienstes in `docker-compose.yml` entfernen. Das Schema legt der Server beim Start
selbst an (Migrationen werden nur angehängt).

## 5. Sicherung

- **SQLite:** Volume `sync-data`, Datei `/data/alraune.db`. Im laufenden Betrieb sichern:
  `docker compose exec sync node -e "new (require('node:sqlite').DatabaseSync)('/data/alraune.db').exec(\"VACUUM INTO '/data/sicherung.db'\")"`
  und danach `docker compose cp sync:/data/sicherung.db .`
- **Postgres:** `docker compose exec postgres pg_dump -U alraune alraune > sicherung.sql`

Die Sicherung enthält nur verschlüsselte Inhalte. Ohne die 24 Wiederherstellungswörter der Personen ist sie
nicht lesbar – auch für dich als Betreiber nicht.

## Was der Server sieht – und was nicht

**Sieht er:** Konten (E-Mail-Adressen), öffentliche Schlüssel von Personen und Geräten, Gerätenamen,
wer in welchem Bereich Mitglied ist und mit welcher Rolle (samt signierter Freigabe), Organisationen mit ihren
Mitgliedern, Rollen, Einladungen und Richtlinien, Zeitpunkte, Größen der Einträge und Links, IP-Adressen
der Anfragen (nur im Speicher für Rate-Limits, nicht in der Datenbank).

**Sieht er nicht:** Inhalte von Projekten, Threads, Chats und Artefakten, **auch keine Titel** – Metadaten
sind genauso verschlüsselt wie der Inhalt, ebenso Namen von Bereichen, Teams und Organisationen und Link-Momentaufnahmen. Raum- und Objekt-Schlüssel liegen nur verschlossen vor.

Logs enthalten keine Tokens, Codes oder Inhalte (Ausnahme: `MAIL_MODE=log` schreibt bewusst den Anmeldecode).

## Sitzungen und Geräte

- Nach der Anmeldung per Code gilt eine Sitzung **15 Minuten**, bis das Gerät sich registriert. Danach ist sie an das
  Gerät gebunden und gilt **180 Tage** ab der Registrierung; dann meldet sich das Gerät neu an.
- Binden geht nur über `POST /v1/devices { certificate, proof }`: `proof` ist die Signatur des Geräteschlüssels über den
  Token genau dieser Anfrage (`deviceBindProof`). Ohne gültigen Nachweis: 403. Ein schon bekanntes Gerät meldet sich
  nach einer neuen Anmeldung mit demselben Zertifikat und frischem Nachweis wieder an (200). Der Kopf `X-Device` bindet
  nie – bei ungebundener Sitzung wird er ignoriert, bei gebundener führt eine abweichende ID zu 403.
- Wird ein Gerät entfernt (`DELETE /v1/devices/:id`), enden sofort seine Sitzungen **und alle, die es ausgestellt hat**
  (z. B. für ein damit gekoppeltes Gerät) – offene Live-Verbindungen eingeschlossen.
- Abmelden: `DELETE /v1/auth/session` beendet die eigene Sitzung.
- Live-Verbindungen (`/v1/live`) müssen sich binnen 10 s anmelden; je IP sind höchstens 50 unangemeldete gleichzeitig
  offen, nach 30 Fehlversuchen in 10 Minuten wird die Adresse vorübergehend abgewiesen.

## Teilen mit Personen (Phase 2)

Vertrag: `packages/protocol/src/wire-share.ts`. Ein Projekt wird geteilt, indem die App einen Bereich `shared`
anlegt (`meta` = verschlossener Name) und das Projekt dorthin verschiebt (`POST /v1/objects/:id/move`).

- **Personen finden:** `GET /v1/accounts/lookup?email=…` – nur Konten mit hinterlegter Identität, ratenbegrenzt
  (30 je 15 Minuten je Konto und je Adresse). Den Sicherheitscode vergleicht ihr außerhalb der App.
- **Freigaben sind signiert:** `POST /v1/spaces/:space/members` nimmt eine `MemberGrant` an, die mit der Identität
  des angemeldeten Kontos für genau diesen Bereich signiert ist (`signGrant` in `packages/protocol/src/share.ts`).
  Der Server prüft die Signatur, kann also keine fremden Bereiche unterschieben.
- **Rollen:** viewer/commenter lesen, editor schreibt ins Log und legt Links an, admin verwaltet Mitglieder und
  Schlüssel, owner alles. Niemand vergibt eine Rolle über seiner eigenen; der letzte owner bleibt. Private Bereiche
  lassen sich nicht teilen.
- **Entfernen und Verlassen:** danach steht der Bereich auf `rotationDue`, bis ein owner/admin-Gerät den Schlüssel
  wechselt (`POST /v1/spaces/:space/rotate`, Version + 1, Freigaben für **alle** verbliebenen Mitglieder und ein neuer
  Inhalts-Schlüssel je Objekt – sonst 409). Das entfernte Mitglied bekommt die neue Version nicht und sieht über den
  Feed nichts mehr; seine Links auf Objekte des Bereichs enden sofort.
- **Schlüssel-Versionen:** Log-Einträge tragen `keyVersion`; `GET /v1/objects/:id/keys` liefert alle Inhalts-Schlüssel.
  Beim Anhängen muss `keyVersion` die aktuelle sein (sonst 409); fehlt sie (Phase-1-Clients), gilt die aktuelle.
- **Verschieben** nur durch owner/admin beider Bereiche, mit der aktuellen Version des Zielbereichs. Objekte mit
  Einträgen unter älteren Schlüsseln (vor einem Schlüsselwechsel) lassen sich nicht verschieben (409).

## Links (nur lesen)

Ein Link ist eine verschlossene Momentaufnahme: `https://<server>/l/<id>#<schlüssel>`. Der Schlüssel steht nur im
Fragment und erreicht den Server nie. `GET /v1/links/:id/body` und die Web-Ansicht `/l/:id` gehen ohne Anmeldung
(Abruf ratenbegrenzt: 120 je 10 Minuten je Adresse) und antworten nach Ablauf oder Löschen mit 404.

Die Web-Ansicht (`web/link.html`, `web/link.css`, `web/link.js` → `web/dist/link.js` per `npm run build`)
entschlüsselt mit libsodium im Browser und setzt Inhalte nur als Text ein. Für `/l/*` gilt eine strenge CSP
(`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; …`) und `Referrer-Policy: no-referrer`. Links legen nur
Mitglieder mit Schreibrecht an; endet ihre Mitgliedschaft, endet der Link.

## Organisationen (Phase 4)

Eine Organisation hat einen eigenen Bereich (`org`) für gemeinsame Projekte und beliebige Teams (Bereiche `team`).
Namen sind verschlossen; der Server kennt E-Mail-Adressen, Rollen (owner/admin/member) und Einladungen.

- **Einladen:** `POST /v1/orgs/:org/invites` verschickt eine Mail wie den Anmeldecode (`MAIL_MODE=log`: ins Log).
  Einladungen gelten 7 Tage. Nach dem Annehmen wartet das Mitglied auf Schlüssel, bis ein Admin-Gerät ihm per
  Freigabe die Bereichs-Schlüssel gibt.
- **Entfernen/Verlassen:** nimmt das Konto aus der Organisation **und allen ihren Bereichen**; diese stehen danach auf
  `rotationDue`.
- **Teams** nehmen nur Mitglieder der Organisation auf (sonst 403); ein Team mit Projekten lässt sich nicht löschen.
- **Richtlinien** (`PATCH /v1/orgs/:org`): `allowLinks: false` → keine Links auf Projekte der Organisation (bestehende
  sind sofort unerreichbar); `allowExternalSharing: false` (Standard) → niemand außerhalb im Org-Bereich, und Projekte
  verlassen die Organisation nicht. `requireSafetyCode` setzt die App durch.
- **Notfall-Zugang:** `PUT /v1/orgs/:org/recovery` (owner) hinterlegt eine eigene Identität der Organisation als
  Pseudo-Konto `org-recovery:<org>` ohne E-Mail. Es kann nur Mitglied in Bereichen dieser Organisation werden; eine
  ersetzte Identität verliert ihre Mitgliedschaften (Schlüsselwechsel fällig).

**Stufen-Grenzen** (gehosteter Dienst) hängen über `AppDeps.limits` ein: `check(konto, 'shareMembers' | 'links' |
'orgs' | 'seats', bereichOderOrg)` wirft bei Überschreitung `limitReached()` (HTTP 402, `code: 'limit'`). Ohne Haken
gibt es keine Grenzen.

## Umgebungsvariablen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Adresse im Container |
| `DATABASE_URL` | – | `postgres://…`; leer = SQLite |
| `SQLITE_PATH` | `/data/alraune.db` | Ort der SQLite-Datei |
| `MAIL_MODE`, `SMTP_URL`, `MAIL_FROM` | Produktion: `off`, sonst `log` | siehe oben |
| `ALLOWED_EMAILS` | – (alle) | zugelassene Adressen/Domains, z. B. `anna@example.org,@firma.de` |
| `AUTH_PEPPER` | zufällig je Start | Geheimnis für Code-Hashes |
| `MAX_ENTRY_BYTES` | 4 MB | Obergrenze je verschlüsseltem Feld |
| `BODY_LIMIT` | 16 MB | Obergrenze je Anfrage |
| `QUOTA_BYTES` | 1 GiB | Speicher je Konto: Summe der Einträge in Bereichen, die dem Konto gehören (auch was Mitglieder dort schreiben); `0` = unbegrenzt. Darüber → HTTP 413 |
| `TRUST_PROXY` | – (aus) | Zahl der Proxy-Stufen (hinter nginx: `1`) oder IP/CIDR-Liste des Proxys; `true` wird abgelehnt |
| `LIVE_MAX_PENDING_PER_IP` | `50` | gleichzeitig offene, noch nicht angemeldete WebSockets je IP |
| `LIVE_AUTH_TIMEOUT_MS` | `10000` | Frist für den Anmelde-Frame eines WebSockets |
| `HOSTED` | `false` | gehosteter Dienst (verbietet `MAIL_MODE=log`) |
| `SERVER_NAME` | `Alraune Sync` | Anzeige in der App |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |

## Stufen und Bezahlen

Nur für den **gehosteten Dienst** (`HOSTED=true`). Selbst gehostet gibt es keine Stufen, keine Grenzen und keine
Abo-Seite: `GET /v1/billing` meldet `hosted:false`, Stufe `enterprise`, alle Grenzen `null` bzw. `orgs:true`,
Anbieter `none`; Speicher regelt weiter `QUOTA_BYTES`.

Gehostet setzt der Server die Grenzen der gebuchten Stufe durch und antwortet mit **HTTP 402**
`{ "code": "limit", "error": "Free erlaubt 2 Geräte – Upgrade unter Abo" }`. Geprüft werden neue Geräte und
Speicher (ersetzt dann `QUOTA_BYTES`; zählt beim Besitzer des Bereichs), Teilen, Links, Organisationen und Plätze über
`LimitChecker.check(konto, art, bereichOderOrg?)`. Nach einer Kündigung gilt wieder `free`: Vorhandenes bleibt
lesbar und erhalten, nur Neues wird begrenzt.

| Variable | Standard | Bedeutung |
|---|---|---|
| `BILLING_PROVIDER` | Entwicklung `mock`, Produktion `none` | `mock` (Attrappe), `stripe` oder `none` (kein Abo, alle bleiben auf `free`) |
| `TIERS_JSON` | Entwicklungs-Standard (unten) | Stufen als JSON-Liste: `{ tier, name, priceMonthly, priceYearly, currency, perSeat?, limits: { devices, storageBytes, shareMembers, links, orgs, seats }, stripePriceMonthly?, stripePriceYearly? }`; `null` = unbegrenzt, Preise in ganzen Währungseinheiten; `free` ist Pflicht |
| `BILLING_MOCK_SECRET` | zufällig je Start | HMAC-Schlüssel der Attrappe für ihre Webhooks |
| `BILLING_MOCK_UNSAFE` | – | erlaubt die Attrappe trotz `NODE_ENV=production` (nur Staging – sie schaltet Stufen ohne Zahlung frei) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | – | für `BILLING_PROVIDER=stripe` |
| `PUBLIC_URL` | aus der Anfrage | öffentliche Adresse für Checkout-Links; mit `NODE_ENV=production`, `HOSTED=true` und Abo-Anbieter Pflicht (sonst bricht der Start ab) |

Standard ohne `TIERS_JSON`: **Free** 2 Geräte, 1 GB, Teilen mit 3 Personen je Bereich, 3 Links, keine Organisationen ·
**Pro** (8 €/Monat) Geräte unbegrenzt, 50 GB, Teilen unbegrenzt, 50 Links · **Team** (12 € je Person) wie Pro plus
Organisationen mit 10 Plätzen · **Enterprise** ohne Grenzen, auf Anfrage.

Endpunkte (Vertrag in `packages/protocol/src/wire-share.ts`): `GET /v1/billing`, `POST /v1/billing/checkout`
`{ tier, interval: "month"|"year" }` → `{ url }`, `POST /v1/billing/portal` → `{ url }`, `POST /v1/billing/webhook`
(ohne Anmeldung, Signatur über den Rohbody, jedes Ereignis wird nur einmal verarbeitet). Nach einer Änderung bekommt das
Konto die Live-Meldung `{ "type": "billing" }`.

**Attrappe** (`BILLING_PROVIDER=mock`): Checkout und Portal zeigen unter `/billing/mock/<id>` eine Seite
„Testzahlung – es fließt kein Geld“ mit *Bezahlen*/*Abbrechen* bzw. *Abo kündigen*. Der Klick erzeugt ein Ereignis,
signiert es wie Stripe (`t=…,v1=…`, HMAC-SHA256 mit `BILLING_MOCK_SECRET`, Kopf `Alraune-Mock-Signature`) und schickt es
im Prozess an `/v1/billing/webhook` – derselbe Weg wie ein echter Anbieter.

**Was für echtes Stripe noch fehlt:** Fertig sind die Prüfung von `Stripe-Signature` (HMAC-SHA256, 5 Minuten Toleranz)
und die Abbildung von `checkout.session.completed` sowie `customer.subscription.created/updated/deleted`
(erwartet `metadata.accountId` und `metadata.tier`, beim Checkout `client_reference_id`). Es fehlen: der Aufruf von
Checkout Session und Billing Portal (`createCheckout`/`createPortal` antworten mit 503), Produkte und Preise im
Stripe-Konto samt `stripePrice…` in `TIERS_JSON`, das Durchreichen der Metadaten an das Abo
(`subscription_data.metadata`), Steuern/Rechnungsadresse und der Webhook-Endpunkt im Stripe-Dashboard. Ereignisse, die
außer der Reihe eintreffen, werden derzeit in Ankunftsreihenfolge angewendet.

## Entwicklung

```sh
cd server
npm install
npm test          # SQLite
# zusätzlich Postgres (Wegwerf-Container, Passwort nur für den Test):
POSTGRES_PASSWORD=alraune docker compose -p alraune-sync-dev --profile postgres up -d postgres
ALRAUNE_TEST_PG=postgres://alraune:alraune@127.0.0.1:55439/alraune npm test
POSTGRES_PASSWORD=alraune docker compose -p alraune-sync-dev --profile postgres down -v
npm run build     # dist/server.js (ein Bündel inkl. packages/protocol)
```

Basis-Images: `postgres` ist in `docker-compose.yml` per Digest gepinnt. `node:24-alpine` im `Dockerfile` ist es
noch nicht (der Digest ließ sich ohne Netz nicht ermitteln) – vor dem Betrieb mit
`docker buildx imagetools inspect node:24-alpine` den Digest holen und als `FROM node:24-alpine@sha256:…` eintragen.

Grenzen dieser Fassung: ein Prozess (Rate-Limits und Live-Meldungen im Speicher), keine großen Dateien (S3 folgt).
