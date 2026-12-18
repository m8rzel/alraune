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
wer in welchem Bereich Mitglied ist und mit welcher Rolle, Zeitpunkte, Größen der Einträge, IP-Adressen
der Anfragen (nur im Speicher für Rate-Limits, nicht in der Datenbank).

**Sieht er nicht:** Inhalte von Projekten, Threads, Chats und Artefakten, **auch keine Titel** – Metadaten
sind genauso verschlüsselt wie der Inhalt. Raum- und Objekt-Schlüssel liegen nur verschlossen vor.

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

Grenzen dieser Fassung (Phase 1): ein Prozess (Rate-Limits und Live-Meldungen im Speicher), noch keine
Einladungen in geteilte Bereiche über die API, keine großen Dateien (S3 folgt).
