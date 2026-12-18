# Alraune Sync – Selbsthosten in fünf Minuten

Der Sync-Server gleicht Projekte, Threads und Chats zwischen deinen Alraune-Geräten ab und ermöglicht
geteilte Bereiche. Alles wird **in der App verschlüsselt**, bevor es den Rechner verlässt. Der Server
speichert nur verschlossene Hüllen und kann sie nicht öffnen.

Lizenz: AGPL-3.0 (siehe `LICENSE`). Das gemeinsame Protokoll-Paket `packages/protocol` steht unter Apache 2.0.

> **Noch nicht extern geprüft.** Weder der Server noch die Verschlüsselung wurden bisher von Dritten
> begutachtet. Nutze ihn bewusst und halte Sicherungen bereit.

## 1. Starten (SQLite, ohne weitere Dienste)

Voraussetzung: Docker mit `docker compose` (Version 2.20 oder neuer) und `git`.

```sh
git clone https://github.com/m8rzel/alraune.git
cd alraune/server
```

Die Einstellungen kommen in eine Datei **`server/.env`** (neben `docker-compose.yml`). Compose liest sie bei jedem
Befehl von selbst – so gelten sie auch nach Neustarts und Updates. Variablen nur vor den Befehl zu schreiben
(`MAIL_MODE=log docker compose up -d`) reicht nicht: beim nächsten `docker compose up -d` ohne sie ist der Mailversand
aus bzw. der Server fällt still auf SQLite zurück. Die `.env` ist per `.gitignore` ausgeschlossen.

```sh
cat > .env <<EOF
# Mailversand (siehe Abschnitt 3); zum Ausprobieren allein: MAIL_MODE=log
MAIL_MODE=smtp
SMTP_URL=smtp://user:pass@mail.example.org:587
MAIL_FROM=Alraune <alraune@example.org>
# fester Wert, damit offene Anmeldecodes einen Neustart überleben
AUTH_PEPPER=$(openssl rand -hex 32)
# Port auf diesem Rechner (nur 127.0.0.1); Standard 8787
SYNC_PORT=8787
EOF
chmod 600 .env
docker compose up -d --build
curl http://127.0.0.1:8787/v1/info
# {"name":"Alraune Sync","protocol":1,"hosted":false,"auth":["email"]}
```

Der erste Bau dauert mit schneller Leitung etwa eine Minute (Node-Basis-Image und npm-Pakete werden geladen). In der `.env` ein `$` im Wert (etwa im
SMTP-Passwort) in einfache Anführungszeichen setzen, Sonderzeichen in `SMTP_URL` URL-kodieren.

Zum Ausprobieren auf dem eigenen Rechner `MAIL_MODE=log` eintragen (Code landet im Log, nur für dich allein):

```sh
docker compose up -d
docker compose logs sync | grep 'Anmeldecode für'
```

Ob die Einstellungen greifen, zeigt die erste Log-Zeile: `docker compose logs sync | grep Speicher` →
`Speicher: SQLite (/data/alraune.db), Mail: smtp, gehostet: false`.

Der Port ist nur an `127.0.0.1` gebunden. Für den Zugriff von anderen Geräten gehört ein Reverse-Proxy
mit TLS davor (z. B. nginx oder Caddy), der `/v1/live` als WebSocket durchreicht. Dann **`TRUST_PROXY=1`**
setzen (eine Proxy-Stufe), damit Rate-Limits die echte Adresse aus `X-Forwarded-For` sehen. Alternativ die
Adressen des Proxys angeben, z. B. `TRUST_PROXY=172.17.0.1` oder `TRUST_PROXY=10.0.0.0/8,127.0.0.1`
(jeweils als Zeile in der `.env`, danach `docker compose up -d`).
`TRUST_PROXY=true` wird abgelehnt (der Server startet nicht): damit könnte jeder Client seine Adresse fälschen.
Die Stufenzahl vertraut der direkten Gegenstelle – der Server darf dann nur über den Proxy erreichbar sein
(wie mit der Port-Bindung an `127.0.0.1` oben).

Mit Caddy genügt zum Beispiel diese `Caddyfile` (holt das Zertifikat selbst und reicht WebSockets durch):

```
sync.example.org {
	reverse_proxy 127.0.0.1:8787
}
```

Bei nginx braucht `/v1/live` die WebSocket-Köpfe (`proxy_http_version 1.1`, `Upgrade`, `Connection "upgrade"`)
und `client_max_body_size` mindestens so groß wie `BODY_LIMIT` (16 MB) – das deckt auch die Teile großer Dateien
(`BLOB_PART_MAX_BYTES`, 8 MB).

## 2. In Alraune eintragen

Einstellungen → Teilen → Server-Adresse: `https://sync.example.org` (lokal: `http://127.0.0.1:8787` bzw. der `SYNC_PORT` aus der `.env`).
Anmelden mit deiner E-Mail-Adresse; du bekommst einen achtstelligen Code.

## 3. Anmeldecodes: Mail-Modus

| `MAIL_MODE` | Verhalten |
|---|---|
| `smtp` | Versand über `SMTP_URL`, z. B. `smtp://user:pass@mail.example.org:587` oder ein lokaler Mail-Fänger wie Mailpit (`smtp://mailpit:1025`). Absender: `MAIL_FROM`. Standard, wenn `SMTP_URL` gesetzt ist. |
| `log` | Der Code steht im Server-Log: `docker compose logs sync \| grep 'Anmeldecode für'`. Gut für Entwicklung oder dich allein, **nicht** für mehrere Personen. Mit `HOSTED=true` verweigert der Server den Start. |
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

SQLite reicht für eine Person oder ein kleines Team. Für mehr diese Zeilen an die `.env` anhängen – am besten
gleich beim ersten Start. Ein späterer Wechsel übernimmt **keine** Daten aus SQLite; Konten und Geräte melden sich
dann neu an.

```sh
cat >> .env <<EOF
COMPOSE_PROFILES=postgres
POSTGRES_PASSWORD=$(openssl rand -hex 24)
DATABASE_URL=postgres://alraune:\${POSTGRES_PASSWORD}@postgres:5432/alraune
EOF
docker compose up -d --build
docker compose logs sync | grep Speicher   # → Speicher: Postgres, …
```

`COMPOSE_PROFILES=postgres` startet den Postgres-Dienst bei jedem `docker compose`-Befehl mit (statt jedes Mal
`--profile postgres`), `${POSTGRES_PASSWORD}` setzt Compose beim Lesen der `.env` ein. Das Passwort steht nur in
der `.env`: geht sie verloren, kommt der Server nicht mehr an die Datenbank (`Start fehlgeschlagen: … password …`
im Log) – also mitsichern. Ein Standard-Passwort gibt es nicht: ohne `POSTGRES_PASSWORD` verweigert das
Postgres-Image die Einrichtung. Der Sync-Dienst wartet, bis Postgres bereit ist.

Postgres ist zusätzlich an `127.0.0.1:55439` erreichbar (für Tests, siehe Entwicklung). Wer das im Betrieb nicht will,
legt neben `docker-compose.yml` eine `docker-compose.override.yml` an – die liest Compose von selbst, und
`git pull` kommt ihr nicht in die Quere:

```yaml
services:
  postgres:
    ports: !reset []
```

Das Schema legt der Server beim Start selbst an (Migrationen werden nur angehängt).

## 5. Sicherung

- **SQLite:** Volume `sync-data`, Datei `/data/alraune.db`. Im laufenden Betrieb sichern:

  ```sh
  docker compose exec sync rm -f /data/sicherung.db
  docker compose exec sync node -e "new (require('node:sqlite').DatabaseSync)('/data/alraune.db').exec(\"VACUUM INTO '/data/sicherung.db'\")"
  docker compose cp sync:/data/sicherung.db ~/alraune-sicherung-$(date +%F).db
  docker compose exec sync rm /data/sicherung.db
  ```

  (`VACUUM INTO` bricht ab, wenn die Zieldatei schon existiert – daher das `rm -f` vorweg.)
- **Postgres:** `docker compose exec postgres pg_dump -U alraune alraune > ~/alraune-sicherung-$(date +%F).sql`
- **Anhänge:** beim Ordner-Speicher liegen sie im selben Volume unter `/data/blobs` (mitsichern, z. B.
  `docker compose cp sync:/data/blobs ~/alraune-blobs-$(date +%F)`); bei S3 sichert der Speicherdienst (Versionierung
  oder Replikation des Buckets). Datenbank und Blobs gehören zusammen: eine Datenbank ohne die Blobs zeigt Anhänge als
  nicht abrufbar, Blobs ohne Datenbank sind nicht zuzuordnen.
- **Immer dazu:** die `.env` (Pepper, Postgres-Passwort).

Sicherungen außerhalb des Repos ablegen (oben: Home-Verzeichnis), damit sie weder in `git status` noch im
Build-Kontext landen.

Die Sicherung enthält nur verschlüsselte Inhalte. Ohne die 24 Wiederherstellungswörter der Personen ist sie
nicht lesbar – auch für dich als Betreiber nicht.

## 6. Aktualisieren

```sh
cd alraune/server
# vorher sichern (Abschnitt 5)
git pull
docker compose up -d --build
docker compose logs sync | grep Speicher
curl http://127.0.0.1:8787/v1/info
```

Daten liegen in den Volumes (`sync-data`, `pg-data`) und bleiben erhalten; neue Migrationen spielt der Server beim
Start selbst ein. Die Einstellungen kommen weiter aus der `.env`. **Nie** `docker compose down -v` – `-v` löscht
die Volumes und damit alle Daten. Alte Image-Schichten räumt `docker image prune` auf.

## Was der Server sieht – und was nicht

**Sieht er:** Konten (E-Mail-Adressen), öffentliche Schlüssel von Personen und Geräten, Gerätenamen,
wer in welchem Bereich Mitglied ist und mit welcher Rolle (samt signierter Freigabe), Organisationen mit ihren
Mitgliedern, Rollen, Einladungen und Richtlinien, Zeitpunkte, Größen der Einträge, Links und angehängten Dateien (samt Teilzahl und welchem Projekt sie gehören), IP-Adressen
der Anfragen (nur im Speicher für Rate-Limits, nicht in der Datenbank).

**Sieht er nicht:** Inhalte von Projekten, Threads, Chats und Artefakten, **auch keine Titel** – Metadaten
sind genauso verschlüsselt wie der Inhalt, ebenso Namen von Bereichen, Teams und Organisationen, Link-Momentaufnahmen sowie Namen, Inhalte und Schlüssel angehängter Dateien. Raum- und Objekt-Schlüssel liegen nur verschlossen vor.

Logs enthalten keine Tokens, Codes oder Inhalte (Ausnahme: `MAIL_MODE=log` schreibt bewusst den Anmeldecode).

**Gleichzeitiges Bearbeiten (Docs, Designs):** Änderungen kommen als verschlossene Yjs-Einträge mit Kennungs-Präfix
`yjs-` ins Log des Projekts. Am Präfix sieht der Server, dass es Änderungen an einem Doc/Design sind – nicht an welchem.
`POST /v1/objects/:id/compact { entry, remove, keyVersion }` (Rechte wie beim Anhängen, Kontingent gilt) hängt eine
Momentaufnahme an und löscht die genannten Einträge – nur solche mit `yjs-`, höchstens 5000 je Aufruf. Gewöhnliche
Datensätze löscht der Server nie. Ältere App-Versionen ignorieren `yjs-`-Einträge; ältere Server ohne diese Route
verdichten nicht (die App gleicht trotzdem ab, das Log wächst nur weiter).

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
(Abruf ratenbegrenzt: 120 je 10 Minuten je Adresse). Ein abgelaufener Link antwortet mit **410** (`code: "expired"`),
ein gelöschter oder unbekannter mit 404; die Web-Ansicht zeigt entsprechend „Link abgelaufen“ bzw. „Link nicht gefunden“.

**Ablauf:** beim Anlegen (`expiresAt`) und nachträglich änderbar (`PUT /v1/links/:id { expiresAt }` – verlängern,
verkürzen oder `null` für ohne Ablauf; ein schon abgelaufener Link lässt sich nicht mehr verlängern oder aktualisieren,
410). Das regelmäßige Aufräumen entfernt beim Ablauf sofort den verschlossenen Inhalt; die leere Zeile bleibt 30 Tage als
Grabstein (damit „abgelaufen“ von „gelöscht“ unterscheidbar bleibt) und wird dann gelöscht. Abgelaufene Links zählen
nicht gegen die Link-Grenze der Stufe.

Die Web-Ansicht (`web/link.html`, `web/link.css`, `web/link.js` und `web/markdown.js` → `web/dist/link.js` per
`npm run build`) entschlüsselt mit libsodium im Browser und setzt Inhalte nur über `createElement`/`textContent` ein –
Markdown (Überschriften, Listen, Tabellen, Code, Zitate, Links nur `http(s)`/`mailto`) wird als Baum gelesen, Roh-HTML
bleibt Text, Bilder werden nicht geladen, sondern als Verweis gezeigt. Unten bietet sie „In Alraune übernehmen“ an:
„In Alraune öffnen“ (`alraune://link/…`, `web/app-link.js`; die App füllt die Adresse nur vor) oder Adresse kopieren und
in der App einfügen. Für `/l/*` gilt eine strenge CSP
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
  Pseudo-Konto `org-recovery:<org>` ohne E-Mail, samt Signatur (`endorsement`) der eigenen Identität des Besitzers – ohne
  gültige Signatur 400/403. Es kann nur Mitglied in Bereichen dieser Organisation werden; eine ersetzte Identität verliert
  ihre Mitgliedschaften (Schlüsselwechsel fällig). Übernehmen (owner/admin, mit Signatur der Notfall-Identität, höchstens
  5 Minuten alt): `POST /v1/orgs/:org/recovery/keys` liefert die versiegelten Freigaben an die Notfall-Identität,
  `POST /v1/orgs/:org/recovery/claim` trägt das eigene Konto mit selbst signierten Freigaben in die Bereiche der
  Organisation ein. Migration 8 ergänzt `orgs.recovery_endorsement`.

**Stufen-Grenzen** (gehosteter Dienst) hängen über `AppDeps.limits` ein: `check(konto, 'shareMembers' | 'links' |
'orgs' | 'seats', bereichOderOrg)` wirft bei Überschreitung `limitReached()` (HTTP 402, `code: 'limit'`). Ohne Haken
gibt es keine Grenzen.

## Umgebungsvariablen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Adresse im Container |
| `SYNC_PORT` | `8787` | nur Compose: Port auf dem Host (an `127.0.0.1` gebunden) |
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
| `BLOB_STORE` | `dir` | Speicher für große Dateien: `dir` (`BLOB_DIR`) oder `s3` (siehe unten) |
| `BLOB_DIR` | `/data/blobs` | Ordner für große Dateien bei `BLOB_STORE=dir` |
| `BLOB_MAX_BYTES` | 256 MB | größte Datei (Chiffrat) je Upload; die App selbst schickt höchstens 30 MB je Anhang |
| `BLOB_PART_MAX_BYTES` | 8 MB | größtes Teil je Anfrage (die App schickt 4 MB + 40 Byte) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, … | – (aus) | Anmeldung mit Firmenkonto, siehe unten |

## Große Dateien: Ordner oder S3

Angehängte Dateien aus abgeglichenen Projekten lädt die App in der App verschlüsselt und in Teilen (je 4 MB) hoch. Der
Server legt die Teile ab – in einem Ordner (`BLOB_STORE=dir`, Standard, `BLOB_DIR`) oder in einem S3-kompatiblen
Speicher (AWS S3, MinIO, Ceph, Cloudflare R2, Hetzner/Scaleway Object Storage …) – und führt in der Datenbank nur
Kennung, Größe, Teilzahl und Zugehörigkeit zum Projekt. Name, Inhalt und Schlüssel der Datei sieht er nie. Der Server
signiert die S3-Anfragen selbst (AWS Signature V4), ein SDK braucht es nicht.

- **Wer darf was:** wie bei den übrigen Projektdaten. Lesen darf jedes Mitglied des Bereichs, dem das Projekt gehört;
  hochladen, wer dort schreiben darf (Besitzer, Admin, Bearbeiten); Teile senden und abschließen nur das Konto, das den
  Upload angelegt hat; löschen dieses Konto oder Besitzer/Admin. Wer aus dem Bereich entfernt wird, kommt an keine
  Datei mehr.
- **Kontingent:** Dateien zählen mit ihrer angekündigten Größe zu `QUOTA_BYTES` (gehostet: Speichergrenze der Stufe) des
  Bereichsbesitzers – zusammen mit den übrigen Einträgen und schon ab Beginn des Uploads (der Platz ist reserviert).
- **Aufräumen:** Uploads, die nach 24 Stunden nicht abgeschlossen sind, entfernt der Server samt Teilen im Speicher.
- **Im Speicher** heißen die Teile `<Präfix>/<Kennung>_<Nummer>`; jedes ist Chiffrat (XChaCha20-Poly1305), 40 Byte
  größer als sein Klartext.

| Variable | Standard | Bedeutung |
|---|---|---|
| `BLOB_STORE` | `dir` | `s3` schaltet S3 ein |
| `BLOB_S3_ENDPOINT` | `https://s3.<Region>.amazonaws.com` | eigener Endpunkt, nur `https://` (z. B. `https://minio.firma.example`); `http://` nur für `localhost`, `127.0.0.1`, `[::1]` (Entwicklung). Ohne Zugangsdaten, Abfrage oder Anker in der Adresse |
| `BLOB_S3_REGION` | `us-east-1` | Region für die Signatur (MinIO: beliebig, meist `us-east-1`) |
| `BLOB_S3_BUCKET` | – (Pflicht) | Bucket, muss bestehen |
| `BLOB_S3_ACCESS_KEY_ID`, `BLOB_S3_SECRET_ACCESS_KEY` | – (Pflicht) | Zugang; nur Rechte `GetObject`, `PutObject`, `DeleteObject` auf den Bucket |
| `BLOB_S3_SESSION_TOKEN` | – | für temporäre Zugangsdaten |
| `BLOB_S3_PATH_STYLE` | mit eigenem Endpunkt `true`, sonst `false` | `https://endpunkt/bucket/schlüssel` statt `https://bucket.endpunkt/schlüssel` |
| `BLOB_S3_PREFIX` | – | Ordner im Bucket, z. B. `alraune` oder `alraune/blobs`. Erlaubt: `A–Z a–z 0–9 _ - .` und `/` zwischen Segmenten; kein führender `/`, kein `//`, keine Segmente `.`/`..`, höchstens 200 Zeichen |

```sh
# Beispiel MinIO hinter TLS
BLOB_STORE=s3 BLOB_S3_ENDPOINT=https://minio.firma.example BLOB_S3_BUCKET=alraune \
BLOB_S3_ACCESS_KEY_ID=… BLOB_S3_SECRET_ACCESS_KEY=…
```

Über die Verbindung zum Speicher laufen Zugangsdaten-Signaturen und Inhalte; deshalb lehnt der Server unverschlüsseltes
`http://` zu anderen Rechnern beim Start ab (auch im selben Compose-Netz – dort MinIO mit TLS betreiben). Ein
ungültiger Endpunkt oder Präfix bricht den Start mit einer Meldung ab.

### Betrieb mit MinIO

MinIO neben dem Sync-Dienst, mit TLS (Zertifikat und Schlüssel unter `/root/.minio/certs/` im Container, Endpunkt dann
`https://minio:9000`) – als `docker-compose.override.yml` (liest Compose von selbst). Das Zertifikat muss auf den Namen
`minio` ausgestellt sein. Stammt es von einer eigenen CA, braucht der Sync-Dienst sie: CA-Datei einbinden und
`NODE_EXTRA_CA_CERTS` darauf setzen (siehe `sync` unten), sonst lehnt Node die Verbindung ab.

```yaml
services:
  minio:
    image: <MinIO-Image>   # z. B. ein gepflegter Nachbau; minio/minio auf Docker Hub wird nicht mehr veröffentlicht
    command: server /data
    environment:
      MINIO_ROOT_USER: ${MINIO_ROOT_USER}
      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD}
    volumes:
      - minio-data:/data
      - ./minio-certs:/root/.minio/certs:ro
    restart: unless-stopped
  sync:
    depends_on: [minio]
    environment:
      NODE_EXTRA_CA_CERTS: /certs/minio-ca.crt   # nur bei eigener CA
    volumes:
      - ./minio-certs/CAs/minio-ca.crt:/certs/minio-ca.crt:ro
volumes:
  minio-data:
```

Dazu in die `.env`: `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (`openssl rand -hex 24`) und die `BLOB_S3_*`-Zeilen von
oben. Den Bucket einmal anlegen (MinIO-Konsole oder `mc mb`), am besten mit einem eigenen Zugang, der nur
`GetObject`, `PutObject` und `DeleteObject` auf diesen Bucket darf, statt mit dem Root-Zugang. Ob es greift, zeigt das
Start-Log: `docker compose logs sync | grep Dateispeicher` → `Dateispeicher: S3 (https://minio:9000, Bucket alraune, Path-Style)`.

Ein späterer Wechsel zwischen Ordner und S3 übernimmt keine vorhandenen Dateien – vorher kopieren (Schlüssel im Bucket
= Dateiname im Ordner, ohne den Unterordner aus den ersten zwei Zeichen).

### Tests

Die Server-Tests prüfen die Signatur gegen die Beispielwerte von AWS, die Umsetzung gegen einen Fake-S3 und die
Endpunkte (`test/blobs.test.ts`) mit Ordner-Speicher gegen SQLite und Postgres. Gegen einen echten Dienst (z. B. einen
Wegwerf-MinIO) zusätzlich: `BLOB_S3_TEST_ENDPOINT=… BLOB_S3_TEST_BUCKET=… BLOB_S3_TEST_KEY=… BLOB_S3_TEST_SECRET=… npm test`.
Der Ende-zu-Ende-Test der App (`tests/file-sync-e2e.test.ts`, braucht `npm run build`) läuft immer mit Ordner-Speicher
und mit `ALRAUNE_TEST_MINIO=http://127.0.0.1:<Port> ALRAUNE_TEST_MINIO_USER=… ALRAUNE_TEST_MINIO_PASSWORD=…` zusätzlich
gegen MinIO (legt einen Wegwerf-Bucket an und prüft, dass dort nur Chiffrat liegt).

## Anmeldung mit Firmenkonto (OpenID Connect)

Neben dem E-Mail-Code kann sich ein Team über den eigenen Identitätsanbieter anmelden (Keycloak, Authentik, Entra ID,
Google Workspace, Okta, Zitadel …). Verfahren: Authorization Code mit PKCE (S256); das `id_token` prüft der Server
selbst (Signatur über das JWKS des Anbieters, `iss`, `aud`/`azp`, `exp`/`nbf`/`iat`, `nonce`). Das Konto hängt wie beim
E-Mail-Code an der E-Mail-Adresse – eine Person, die sich vorher per Code angemeldet hat, landet im selben Konto.

| Variable | Standard | Bedeutung |
|---|---|---|
| `OIDC_ISSUER` | – (aus) | Aussteller, exakt wie im Discovery-Dokument, z. B. `https://id.firma.de/realms/team` |
| `OIDC_CLIENT_ID` | – (Pflicht) | Client beim Anbieter |
| `OIDC_CLIENT_SECRET` | – | vertraulicher Client; leer = öffentlicher Client (nur PKCE) |
| `OIDC_ALLOWED_DOMAINS` | – (alle) | erlaubte E-Mail-Domains, z. B. `firma.de,firma.com`; `ALLOWED_EMAILS` gilt zusätzlich |
| `OIDC_SCOPES` | `openid email profile` | muss `openid` enthalten |
| `OIDC_TRUST_UNVERIFIED_EMAIL` | `false` | E-Mail auch ohne `email_verified: true` übernehmen – nur, wenn der Anbieter die Adressen selbst verwaltet (siehe unten). **Nur zusammen mit `OIDC_ALLOWED_DOMAINS`**, sonst bricht der Start ab |
| `PUBLIC_URL` | – (Pflicht mit OIDC) | öffentliche Adresse dieses Servers; daraus wird die Rücksprung-Adresse |

Beim Anbieter als **Redirect URI** eintragen: `<PUBLIC_URL>/v1/auth/oidc/callback`. `PUBLIC_URL` muss dieselbe Adresse
sein, die in der App eingetragen ist (die App öffnet nur Anmeldeadressen des eingestellten Servers).

Ablauf in der App, ohne lokalen Port: „Mit Firmenkonto anmelden“ öffnet den System-Browser und zeigt einen Code wie
`K7QX-2MPA`. Nach der Anmeldung beim Anbieter fragt die Seite des Servers nach diesem Code – die Person **tippt ihn aus
ihrer App ab**; die Seite zeigt ihn nicht. Nur bei passendem Code gibt der Server die Anmeldung frei, und die App holt
die Sitzung mit einem geheimen Einmal-Code ab (`POST /v1/auth/oidc/poll`). Wer einen fremd gestarteten Anmeldelink
untergeschoben bekommt, kennt den Code nicht; ein Klick allein gibt nichts frei. Nach 5 falschen Eingaben ist der
Vorgang beendet; nach 10 Minuten verfällt er. „Abbrechen“ in der App löscht den Vorgang auf dem Server
(`POST /v1/auth/oidc/cancel` mit dem Abholcode; antwortet immer `{ok:true}`, auch bei unbekanntem Vorgang). Danach führen
ein noch offener Startlink, der Rücksprung vom Anbieter und die Code-Eingabe ins Leere.

Sicherheit:
- Laufende Vorgänge liegen in der Datenbank (Tabelle `oidc_flows`, Migration 7, SQLite und Postgres) mit Ablaufzeit,
  nur mit Hashes von Code, Abholcode, Cookie und `state`; `nonce` und PKCE-Verifier nur bis zum Rücksprung. Ein Neustart
  mitten im Ablauf verliert nichts, mehrere Instanzen hinter einem Lastverteiler teilen sich die Vorgänge. Das
  minütliche Aufräumen löscht abgelaufene Zeilen. Höchstens 5000 offene Vorgänge; darüber antwortet `/begin` mit 429.
- `state` ist an den Browser gebunden (HttpOnly-Cookie, `SameSite=Lax`, Pfad `/v1/auth/oidc`); Start-Link, `state`,
  Code-Eingabe und Abholcode sind je einmal einlösbar (bedingte Updates, auch bei gleichzeitigen Aufrufen).
- Bleibt: Wer die Person dazu bringt, einen Code abzutippen, den er ihr nennt („Gib bitte K7QX-2MPA ein“), erreicht
  dasselbe wie bei jedem Gerätecode-Verfahren. Die Seite warnt davor ausdrücklich.
- Nur asymmetrische Signaturen (RS/PS/ES); `none` und HMAC werden abgelehnt. Discovery, JWKS und Token-Tausch nur über
  https.
- Übernahme per E-Mail: Wer beim Anbieter eine Adresse frei eintragen kann, könnte sonst fremde Konten erreichen. Daher
  standardmäßig nur `email_verified: true`, und `OIDC_ALLOWED_DOMAINS` sollte auf die eigenen Domains begrenzt sein.
  Entra ID liefert `email_verified` meist nicht; dort `OIDC_TRUST_UNVERIFIED_EMAIL=true` nur mit einem Single-Tenant-
  Client und `OIDC_ALLOWED_DOMAINS` auf die verifizierten Domains des Tenants setzen. Ohne Domain-Liste nimmt der
  Server `OIDC_TRUST_UNVERIFIED_EMAIL=true` nicht an (Start bricht mit Meldung ab).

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
(ohne Anmeldung, Signatur über den Rohbody, jedes Ereignis wird nur einmal verarbeitet). `usage` in `GET /v1/billing`
nennt nur Zahlen des angemeldeten Kontos: `storageBytes` = `storageLogBytes` (Log) + `storageFileBytes` (Anhänge, auch
angekündigte) in Bereichen, deren Besitzer das Konto ist – Mitglieder fremder Bereiche zahlen dafür nichts. Nach einer Änderung bekommt das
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

Grenzen dieser Fassung: ein Prozess (Rate-Limits und Live-Meldungen im Speicher). Große Dateien werden vollständig im
Speicher des Servers gehalten, aber nur je Teil (höchstens `BLOB_PART_MAX_BYTES`).
