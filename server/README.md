# Alraune Sync – Selbsthosten in fünf Minuten

Der Sync-Server gleicht Projekte, Threads und Chats zwischen deinen Alraune-Geräten ab und ermöglicht
geteilte Bereiche. Alles wird **in der App verschlüsselt**, bevor es den Rechner verlässt. Der Server
speichert nur verschlossene Hüllen und kann sie nicht öffnen.

Lizenz: AGPL-3.0 (siehe `LICENSE`). Das gemeinsame Protokoll-Paket `packages/protocol` steht unter Apache 2.0.

> **Noch nicht extern geprüft.** Weder der Server noch die Verschlüsselung wurden bisher von Dritten
> begutachtet. Nutze ihn bewusst und halte Sicherungen bereit.

## 1. Starten (SQLite, ohne weitere Dienste)

Voraussetzung: Docker mit `docker compose` (Version 2.24 oder neuer) und `git`.

```sh
git clone https://github.com/m8rzel/alraune.git
cd alraune/server
```

Die Einstellungen kommen in eine Datei **`server/.env`** (neben `docker-compose.yml`). Compose liest sie bei jedem
Befehl von selbst und reicht alle Zeilen an den Sync-Dienst weiter (`env_file`) – so gelten sie auch nach Neustarts und Updates. Variablen nur vor den Befehl zu schreiben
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
# {"name":"Alraune Sync","protocol":1,"protocolMin":1,"minApp":null,"hosted":false,"auth":["email"]}
curl http://127.0.0.1:8787/readyz
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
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

**Achtung bei offener Anmeldung:** Im Selbstbetrieb gibt es standardmäßig keine Speichergrenze (`QUOTA_BYTES`,
`BLOB_MAX_BYTES`). Ist der Server öffentlich erreichbar und `ALLOWED_EMAILS` leer, kann jeder mit einer E-Mail-Adresse
ein Konto anlegen und den Speicher füllen – dann `ALLOWED_EMAILS` oder `QUOTA_BYTES` setzen. Der Server warnt beim
Start, wenn beides fehlt und Anmeldecodes per Mail verschickt werden.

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

Zu alte Apps: mit `MIN_APP_VERSION=x.y.z` lehnt der Server Apps unter dieser Version mit **426** (`code: "upgrade"`)
ab; die App zeigt „Bitte Alraune aktualisieren – der Server verlangt mindestens Version …“. Ohne die Variable gilt
jede App, solange das Protokoll passt (siehe „Betrieb: Zustand, Versionen, Logs, Missbrauchsschutz“).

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

**Fortschritt beim Abgleich:** `GET /v1/feed` und `GET /v1/objects/:id/log` nennen mit `count=1` zusätzlich `total` –
wie viele Einträge nach `after` anstehen (nur gezählt, wenn es mehr als eine Seite gibt; ein `COUNT` über das Log des
Kontos bzw. Objekts). Die App fragt das nur für die erste Seite eines Abgleichs und zeigt daraus „1 200 von 3 000
Einträgen“. Ältere Server lassen `total` weg, die App zeigt dann nur die bisher übernommenen Einträge.

**Gleichzeitiges Bearbeiten (Docs, Designs):** Änderungen kommen als verschlossene Yjs-Einträge mit Kennungs-Präfix
`yjs-` ins Log des Projekts. Am Präfix sieht der Server, dass es Änderungen an einem Doc/Design sind.
`POST /v1/objects/:id/compact { entry, remove, keyVersion }` (Rechte wie beim Anhängen, Kontingent gilt) hängt eine
Momentaufnahme an und löscht die genannten Einträge – nur solche mit `yjs-`, höchstens 5000 je Aufruf. Neuere Apps
hängen eine Artefakt-Marke an (`yjs-a…`, Abschnitt „Rechte je Artefakt“): daran sieht der Server, welche Einträge zum
selben Doc/Design gehören (nicht zu welchem). Gewöhnliche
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

## Rechte je Artefakt (Doc, Design, Whiteboard)

Innerhalb eines geteilten Projekts lässt sich das **Bearbeiten** einzelner Docs, Designs und Whiteboards für ein
Mitglied (oder für alle mit Schreibrecht, `account: "*"`) auf „nur lesen“ bzw. „nur kommentieren“ einschränken.
Vertrag: `packages/protocol/src/wire-share.ts` (Abschnitt „Rechte je Artefakt“), Code: `src/rights.ts`, Tabelle
`object_rights` (Migration 10, SQLite und Postgres).

- Yjs-Kennungen tragen eine **Artefakt-Marke**: `yjs-a` + 22 Zeichen Marke + 22 Zeichen Hash. Die Marke ist
  BLAKE2b-128 über Objekt-ID und Doc-Kennung (zufällig, ~71 Bit) – der Server sieht, welche Einträge zum selben
  Artefakt gehören, nicht zu welchem.
- `GET /v1/objects/:id/rights` (Mitglieder; wer nicht verwaltet, sieht nur eigene und `*`),
  `PUT /v1/objects/:id/rights { tag, account, role: "viewer" | "commenter" | null }` (nur owner/admin; owner/admin
  selbst sind nicht einschränkbar; höchstens 2000 Einschränkungen je Projekt). Live-Meldung `spaces`/`rights`.
- Beim Anhängen (`POST …/log`) und Verdichten (`POST …/compact`) antwortet der Server mit **403**, wenn eine Kennung die
  Marke eines Artefakts trägt, an dem das Konto eingeschränkt ist – oder eine Yjs-Kennung ohne Marke ist, solange das
  Konto irgendwo im Projekt eingeschränkt ist. Der ganze Stapel wird dann abgelehnt.
- Entfernen eines Mitglieds löscht seine Einschränkungen.
- **Lesen** lässt sich so nicht einschränken (alle Mitglieder haben den Inhalts-Schlüssel des Projekts). Dafür gibt es
  nur einen eigenen Bereich (eigenes Projekt) oder einen Lese-Link.
- Ältere Apps senden Yjs-Einträge ohne Marke: Für nicht eingeschränkte Mitglieder geht das weiter, eingeschränkte
  bekommen 403, bis sie aktualisieren.

## Links (nur lesen)

Ein Link ist eine verschlossene Momentaufnahme: `https://<server>/l/<id>#<schlüssel>`. Der Schlüssel steht nur im
Fragment und erreicht den Server nie. `GET /v1/links/:id/body` und die Web-Ansicht `/l/:id` gehen ohne Anmeldung
(Abruf ratenbegrenzt: 120 je 10 Minuten je Adresse, 600 je 10 Minuten je Link über alle Adressen; nach 30 Abfragen
unbekannter Link-IDs ist eine Adresse für den Rest der 10 Minuten gesperrt). Ein abgelaufener Link antwortet mit **410** (`code: "expired"`),
ein gelöschter oder unbekannter mit 404; die Web-Ansicht zeigt entsprechend „Link abgelaufen“ bzw. „Link nicht gefunden“.

**Ablauf:** beim Anlegen (`expiresAt`) und nachträglich änderbar (`PUT /v1/links/:id { expiresAt }` – verlängern,
verkürzen oder `null` für ohne Ablauf; ein schon abgelaufener Link lässt sich nicht mehr verlängern oder aktualisieren,
410). Das regelmäßige Aufräumen entfernt beim Ablauf sofort den verschlossenen Inhalt; die leere Zeile bleibt 30 Tage als
Grabstein (damit „abgelaufen“ von „gelöscht“ unterscheidbar bleibt) und wird dann gelöscht. Abgelaufene Links zählen
nicht gegen die Link-Grenze der Stufe.

Die Web-Ansicht (`web/link.html`, `web/link.css`, `web/link.js` und `web/markdown.js` → `web/dist/link.js` per
`npm run build`) entschlüsselt mit libsodium im Browser und setzt Inhalte nur über `createElement`/`textContent` ein –
Markdown (Überschriften, Listen, Tabellen, Code, Zitate, Links nur `http(s)`/`mailto`) wird als Baum gelesen, Roh-HTML
bleibt Text, Bilder werden nicht geladen, sondern als Verweis gezeigt. Docs erscheinen als Markdown, Designs als Kacheln
mit den Board-Namen; ein Klick zeigt das Board verkleinert in `<iframe sandbox="" srcdoc>` (`web/board-frame.js`: keine
Skripte, eigener Origin, nichts wird nachgeladen). Unten bietet sie „In Alraune übernehmen“ an:
„In Alraune öffnen“ (`alraune://link/…`, `web/app-link.js`; die App füllt die Adresse nur vor) oder Adresse kopieren und
in der App einfügen. Für `/l/*` gilt eine strenge CSP
(`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
frame-src blob:; object-src blob:; …` – PDF-Rahmen nur aus blob:, Inline-Stile und `data:`-Bilder brauchen die Boards, die die CSP erben; Skripte bleiben streng)
und `Referrer-Policy: no-referrer`. Eine Momentaufnahme mit Docs und Designs bleibt unter 4 MB (App-Grenze 3 000 000
Byte JSON); wer `MAX_ENTRY_BYTES` kleiner setzt, bekommt große Links mit 413 abgelehnt. Links legen nur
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

## Betrieb: Zustand, Versionen, Logs, Missbrauchsschutz

**Zustand.** `GET /healthz` antwortet `{"status":"ok"}`, solange der Prozess lebt (ohne Abhängigkeiten – für den
Container-`HEALTHCHECK`). `GET /readyz` prüft Datenbank (`SELECT 1`) und Dateispeicher (Ordner beschreibbar bzw. S3-Zugang
gültig, je höchstens 3 s) und antwortet 200 oder **503** mit `{"status":"fail","checks":{"database":…,"storage":…}}` –
für Lastverteiler. Das Ergebnis gilt 5 s; Fehlertexte stehen nur im Log, nie in der Antwort.

**Versionen.** Die App schickt bei jeder Anfrage `X-Client-Protocol` (ihre Protokollversion) und `X-Client-Version`
(App-Version). `/v1/info` nennt `protocol` (höchste) und `protocolMin` (älteste angenommene Protokollversion) sowie
`minApp`. Liegt die App darunter, antwortet der Server mit **426** (`code: "upgrade"`); `/v1/info` bleibt offen, damit
die App die Meldung zeigen kann. Ist umgekehrt der Server zu alt (sein `protocol` unter dem Minimum der App), meldet die
App „Der Server ist älter als diese App …“. Anfragen ohne die Köpfe (ältere Apps, Web-Ansicht) prüft der Server nicht.
Protokollversion anheben heißt: erst den Server ausrollen, der alt **und** neu spricht (`protocolMin` bleibt), dann die
App; `PROTOCOL_MIN` erst anheben, wenn keine alte App mehr bedient werden soll.

**Logs.** JSON-Zeilen (pino) auf stdout. Anfragen erscheinen nur als Methode, Pfad und Status – ohne Query, mit
Platzhaltern statt Kopplungs- und Link-IDs. Kopfzeilen `Authorization`, `Cookie`, `X-Device` und Felder `email`, `token`,
`password`, `body` werden entfernt; jede Meldung und jeder Fehlertext (auch von SMTP, Postgres, S3) läuft durch eine
Bereinigung, die E-Mail-Adressen, Bearer-Tokens, lange Zufallswerte und Zugangsdaten in Adressen ersetzt (`src/log.ts`).
Einzige Ausnahme: `MAIL_MODE=log` schreibt den Anmeldecode samt Adresse bewusst ins Log (nur Entwicklung).

**Rate-Limits** (im Speicher, je Prozess; höchstens 200 000 Schlüssel, darüber fliegen erst abgelaufene, dann die ältesten):

| Stelle | Grenze |
|---|---|
| Anmeldecode anfordern | 10 je 15 min je IP · 5 je 15 min je Adresse · 20 je Tag je Adresse |
| Code prüfen | 30 je 15 min je IP · 5 Versuche je Code |
| Link-Abruf (öffentlich) | 120 je 10 min je IP · 600 je 10 min je Link · 30 unbekannte IDs je 10 min je IP |
| Links anlegen | 120 je Stunde je Konto |
| Uploads | 300 neue Dateien je 10 min je Konto · 3000 Teile je 10 min je Konto |
| Personen suchen, Einladungen, Kopplung, OIDC | siehe die jeweiligen Abschnitte |

Größen: `BODY_LIMIT` je Anfrage, `MAX_ENTRY_BYTES` je Feld, `BLOB_MAX_BYTES` je Datei (Standard: keine Grenze – Dateien
gehen in Teilen, der Server hält nie mehr als ein Teil im Speicher); gehostet zusätzlich `limits.fileBytes` der Stufe
(Größe der Datei selbst, ohne die 40 Byte Verschlüsselung je Teil; kleinste Grenze unter den Besitzern des Bereichs,
darüber 402 `limit` mit „… erlaubt Dateien bis …“, die App zeigt dazu den Weg zu Einstellungen → Abo). Passwort-Links:
das Passwort prüft allein der Browser (Argon2id), der Server sieht es nie – Versuche lassen sich deshalb nur über den
Abruf des Rumpfs bremsen; der Schutz ist die Stärke des Passworts plus der Fragment-Schlüssel.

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
| `QUOTA_BYTES` | 0 (keine Grenze) | Speicher je Konto: Summe der Einträge in Bereichen, die dem Konto gehören (auch was Mitglieder dort schreiben); `0` = unbegrenzt. Darüber → HTTP 413 |
| `TRUST_PROXY` | – (aus) | Zahl der Proxy-Stufen (hinter nginx: `1`) oder IP/CIDR-Liste des Proxys; `true` wird abgelehnt |
| `LIVE_MAX_PENDING_PER_IP` | `50` | gleichzeitig offene, noch nicht angemeldete WebSockets je IP |
| `LIVE_AUTH_TIMEOUT_MS` | `10000` | Frist für den Anmelde-Frame eines WebSockets |
| `HOSTED` | `false` | gehosteter Dienst (verbietet `MAIL_MODE=log`) |
| `SERVER_NAME` | `Alraune Sync` | Anzeige in der App |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |
| `BLOB_STORE` | `dir` | Speicher für große Dateien: `dir` (`BLOB_DIR`) oder `s3` (siehe unten) |
| `BLOB_DIR` | `/data/blobs` | Ordner für große Dateien bei `BLOB_STORE=dir` |
| `BLOB_MAX_BYTES` | keine | größte Datei (Chiffrat) je Upload in Byte; leer, `none` oder `0` = keine Grenze. Die App hat selbst keine Größengrenze für Anhänge (technisch höchstens 10 000 Teile zu 4 MB, gut 40 GB); gehostet gilt zusätzlich die Grenze der Stufe |
| `BLOB_PART_MAX_BYTES` | 8 MB | größtes Teil je Anfrage (die App schickt 4 MB + 40 Byte) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, … | – (aus) | Anmeldung mit Firmenkonto, siehe unten |
| `MIN_APP_VERSION` | – (jede) | älteste angenommene App-Version `x.y.z`; ältere Apps bekommen 426 `upgrade` |
| `RATE_LIMITS` | `true` | Rate-Limits ein/aus (aus nur für Tests) |
| `PUBLIC_URL` | – | öffentliche Adresse; Pflicht für die Konto-Seiten (Anmeldelinks, Passkeys) und für Checkout-Links |
| `ACCOUNT_DELETE_GRACE_DAYS` | `14` | Karenzzeit beim Konto löschen in ganzen Tagen (0–365); `0` = sofort löschen |
| `BLOB_S3_ALLOW_HTTP` | `false` | S3 per http auch außerhalb von localhost – nur im selben privaten Docker-Netz (Cloud-Profil mit MinIO) |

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

## Alraune Cloud (gehosteter Modus) lokal betreiben

`deploy/compose.cloud.yml` startet den gehosteten Dienst komplett auf einem Rechner – ohne Netzverbindung nach außen:

| Dienst | Image | Rolle |
|---|---|---|
| `sync` | aus `server/Dockerfile` | Sync-Server mit `HOSTED=true`, `NODE_ENV=production`, Konto-Seiten unter `/konto`, Web-Ansicht für Links unter `/l/…` |
| `postgres` | `postgres:16-alpine` | Datenbank (Volume `pg-data`) |
| `minio` | `cgr.dev/chainguard/minio` (`MINIO_IMAGE`) | S3 für große Dateien; Bucket `alraune` wird beim Start als Ordner angelegt (Volume `minio-data`). `minio/minio` wird nicht mehr veröffentlicht |
| `mailpit` | `axllent/mailpit` | fängt alle Mails ab (Anmeldecodes, Anmeldelinks, Einladungen); Oberfläche/API auf `127.0.0.1:8025` |
| `caddy` | `caddy:2-alpine` | TLS davor (`tls internal`, lokale CA), einziger Weg zum Sync-Server: `https://localhost:8443` |

Start mit einem Befehl (im Ordner `server/`):

```sh
deploy/cloud-up.sh
# legt beim ersten Mal deploy/.env.cloud mit Zufalls-Geheimnissen an (Postgres, MinIO, AUTH_PEPPER, Attrappe),
# baut das Image und wartet, bis alle Dienste gesund sind (healthchecks, docker compose up --wait)
```

Danach: Konto-Seiten `https://localhost:8443/konto`, abgefangene Mails `http://127.0.0.1:8025`. Der Browser warnt vor
dem Zertifikat der lokalen CA; vertrauen lässt sie sich mit
`docker compose -f deploy/compose.cloud.yml --env-file deploy/.env.cloud cp caddy:/data/caddy/pki/authorities/local/root.crt .`
(für Node/Electron: `NODE_EXTRA_CA_CERTS=root.crt`). Ports und Adresse ändern: `HTTPS_PORT`, `PUBLIC_URL` (muss dazu
passen), `MAILPIT_PORT` in `deploy/.env.cloud`; Vorlage `deploy/cloud.env.example`. Eine zweite Datei geht mit
`ALRAUNE_CLOUD_ENV=/pfad/env deploy/cloud-up.sh` (eigener `COMPOSE_PROJECT_NAME`). Stoppen:
`docker compose -f deploy/compose.cloud.yml --env-file deploy/.env.cloud down` (mit `-v` samt Daten).

Bezahlt wird lokal über die **Attrappe** (`BILLING_PROVIDER=mock`, `BILLING_MOCK_UNSAFE=true` – nötig, weil der Container
mit `NODE_ENV=production` läuft). Für den Stripe-Testmodus `BILLING_PROVIDER=stripe`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET` und `BILLING_MOCK_UNSAFE=false` setzen. App gegen die lokale Cloud:
`LEITSTAND_CLOUD_URL=https://localhost:8443 NODE_EXTRA_CA_CERTS=root.crt` (Adresse zentral in `src/shared/cloud.ts`;
ohne Variable nutzt die App `CLOUD_URL_DEFAULT`, also https://cloud.alraune.work).

Gehostet läuft die Cloud unter https://cloud.alraune.work auf crew (`deploy/compose.crew.yml`, Ausrollen über
`sync-deploy.yml`), mit Mailversand über das Netcup-Webhosting und Bezahlen über die Stripe-Sandbox. Für den echten
Betrieb fehlen noch: Stripe-Live-Schlüssel, S3 mit TLS (dann ohne `BLOB_S3_ALLOW_HTTP`), Sicherungen der Volumes,
Rechtstexte (Impressum, Datenschutz, AGB).

## Konto-Seiten im Web (`/konto`)

Schlichte Seiten ohne Framework (`web/account.html`, `account.js`, `account.css`, Gestaltung wie die Link-Ansicht),
strenge CSP (`script-src 'self'`, kein Inline, kein Einbetten). Sie brauchen `PUBLIC_URL`; ohne antworten die
Anmelde-Routen mit 503 – Links in Mails werden nie aus dem Host-Kopf gebaut.

- **Anmelden per E-Mail-Link**: `POST /v1/web/auth/email { email }` schickt `PUBLIC_URL/konto/anmelden#t=<token>`
  (Geheimnis hinter `#`, also nie im Server-Log oder Referrer), 15 Minuten gültig, einmal einlösbar
  (`POST /v1/web/auth/verify { token }`), je Adresse 5 und je IP 10 Anforderungen in 15 Minuten. Nicht zugelassene
  Adressen (`ALLOWED_EMAILS`) bekommen dieselbe Antwort ohne Mail.
- **Übergabe aus der App**: `POST /v1/web/auth/handoff { section? }` (App-Sitzung) → Einmal-Link, 2 Minuten gültig;
  die App öffnet ihn im Browser („Konto verwalten“, „Konto im Browser“) und prüft vorher, dass er auf den eingestellten
  Server und genau `/konto/anmelden` zeigt.
- **Passkeys** (WebAuthn, ohne Bibliothek: `src/webauthn.ts`): Registrieren in der Browser-Sitzung
  (`POST /v1/web/passkeys/options`, `POST /v1/web/passkeys`), Anmelden ohne E-Mail (`POST /v1/web/passkey/login/options`,
  `…/verify`, auffindbare Schlüssel). Geprüft werden Herkunft (`PUBLIC_URL`), RP-ID-Hash, Bestätigung am Gerät,
  Signatur (ES256, EdDSA, RS256) und der Signaturzähler (darf nicht zurückgehen). Keine Attestierung (`none`).
  Höchstens 10 Passkeys je Konto. Passkeys melden nur auf den Konto-Seiten an – die Schlüssel der App (24 Wörter)
  berühren sie nicht.
- **Browser-Sitzung**: Cookie `__Host-alraune_web` (HttpOnly, Secure, SameSite=Strict), 12 Stunden. Sie erreicht nur
  die `/v1/web/…`-Routen und eine feste Liste vorhandener Routen: `/v1/billing…`, `/v1/orgs…`, `/v1/invites…`,
  `/v1/me` – nie Bereiche, Log, Geräte oder Kopplung. Jede Anfrage braucht den Kopf `X-Alraune-Web: 1` und, falls
  gesendet, `Origin` gleich `PUBLIC_URL` (CSRF); einzige Ausnahme ist der Export-Download (nur lesend).
- **Abo und Rechnungen**: die Seite ruft `GET /v1/billing`, `POST /v1/billing/checkout` und `/portal` und leitet auf die
  gelieferte Zahlungsseite weiter; Rechnungen aus `GET /v1/billing/invoices` (`InvoiceWire[]`, Betrag `amount` in Cent);
  ohne Zahlungsanbieter (404) steht dort ein Hinweis.
- **Organisation und Sitze**: über die Org-Routen; Namen sind verschlüsselt und erscheinen nur als Kennung. Admins
  laden per E-Mail ein.
- **Daten exportieren**: `GET /v1/web/account/export` → ZIP (ohne Kompression, gestreamt): `konto.json` (Konto, Geräte,
  Sitzungen ohne Tokens, Passkeys ohne Schlüssel, Bereiche mit Rolle, Organisationen, Links, Abo),
  `bereiche/<id>/objekte.json`, `bereiche/<id>/log/<objekt>.jsonl`, `bereiche/<id>/dateien/<blob>.bin`, `LIESMICH.txt`.
  Inhalte sind Chiffrat; Klartext exportiert die App. Höchstens 5 Exporte je Stunde; ohne ZIP64 (bis 4 GiB).
- **Konto löschen**: `GET /v1/web/account/deletion` zeigt, was verschwindet, was im Weg steht, die Karenzzeit
  (`graceDays`) und ein vorgemerktes Datum (`deleteAt`); `DELETE /v1/web/account { confirm: <E-Mail> }` nur mit einer
  Anmeldung, die jünger als 30 Minuten ist. Im Weg stehen: ein laufendes Abo (erst kündigen – ein zum Periodenende
  gekündigtes stört nicht), Organisationen und geteilte Bereiche, deren einziger Besitzer das Konto ist und in denen
  noch andere sind (erst in der App übergeben).
  - **Karenzzeit** (`ACCOUNT_DELETE_GRACE_DAYS`, Standard 14 Tage): `DELETE` merkt nur vor (Migration 13:
    `accounts.delete_requested_at`, `delete_after`) und antwortet `{ scheduled: true, deleteAt }`. Bis dahin ist das
    Konto **gesperrt**: jede App-Anfrage bekommt **403** `code: "deletion_pending"` mit Datum und Weg zum Zurücknehmen
    (lesen wie schreiben, auch `/v1/web/auth/handoff`), offene Live-Verbindungen werden mit **4403** geschlossen, neue
    ebenso (ohne als Fehlversuch zu zählen); die Browser-Sitzung erreicht Abo, Organisationen, Einladungen und
    `/v1/me` nicht mehr. Die Konto-Seiten zeigen Datum, „Löschen zurücknehmen“ (`POST /v1/web/account/restore`) und
    den Export. Zurücknehmen braucht eine Browser-Sitzung – während der Sperre entsteht die nur per E-Mail-Link oder
    Passkey. App-Sitzungen bleiben bestehen: nach dem Zurücknehmen gleicht die App ohne neue Anmeldung wieder ab.
  - **Während der Karenzzeit**: Abo und Abrechnung – nichts Neues: Checkout und Portal sind gesperrt, ein laufendes Abo
    kann es nicht geben (Hindernis), ein gekündigtes läuft wie gebucht aus; Webhooks des Anbieters wirken weiter.
    Geteilte Bereiche und Organisationen bleiben für die anderen Mitglieder unverändert sichtbar und nutzbar.
    Einladungen in Organisationen, die mit dem Konto verschwinden (nur noch dieses Konto ist Mitglied), werden beim
    Vormerken gelöscht – sonst könnte jemand beitreten und die endgültige Löschung blockieren; andere Einladungen
    (an das Konto oder von ihm in Organisationen mit weiteren Mitgliedern) bleiben bis zum endgültigen Löschen.
  - **Endgültig** löscht der Aufräum-Lauf (jede Minute, `sweepAccounts`) Konten, deren Frist abgelaufen ist – derselbe
    Weg wie sofort, nur wenn die Vormerkung noch steht (gleichzeitiges Zurücknehmen gewinnt). Steht beim Ablauf ein
    Hindernis im Weg (selten, z. B. wurde dem Konto inzwischen ein Bereich mit anderen Mitgliedern übergeben), bleibt
    das Konto gesperrt und vorgemerkt; der Lauf versucht es weiter und schreibt eine Warnung ins Log.
  - **Mails** (über den Mailer, Link nur aus `PUBLIC_URL`): beim Vormerken (Datum, so nimmst du es zurück), beim
    Zurücknehmen und nach dem endgültigen Löschen. Ein Fehler beim Versand hält nichts auf (nur Log).
  - `ACCOUNT_DELETE_GRACE_DAYS=0`: sofort wie früher (Antwort `{ deleted: true }`, Mail „gelöscht“).

  Gelöscht wird in einer Transaktion: eigene Bereiche (nur dieses Konto ist Mitglied) samt Objekten, Log, Schlüsseln,
  Links und Blobs (danach auch im Blob-Speicher), Organisationen ohne weitere Mitglieder, Mitgliedschaften (übrige
  Bereiche bekommen „Schlüsselwechsel fällig“), Rechte je Artefakt, die auf das Konto lauten, Geräte, App- und
  Browser-Sitzungen (offene Live-Verbindungen werden geschlossen), Passkeys, offene Anmeldungen und Einladungen. Was das
  Konto in fremde Bereiche geschrieben hat, bleibt dort (es gehört zum gemeinsamen Inhalt). Abrechnungs-Ereignisse
  bleiben ohne Konto-Bezug stehen. **Löschfrist**: Datenbank und Blob-Speicher nach Ablauf der Karenzzeit (höchstens
  etwa eine Minute später); in Sicherungen bis zum Ende ihrer Aufbewahrung – die legt der Betrieb fest (noch nicht
  festgelegt); die Konto-Seite nennt deshalb dafür keine Frist.

## Stufen und Bezahlen

Nur für den **gehosteten Dienst** (`HOSTED=true`). Selbst gehostet gibt es keine Stufen, keine Grenzen und keine
Abo-Seite: `GET /v1/billing` meldet `hosted:false`, Stufe `enterprise`, alle Grenzen `null` bzw. `orgs:true`,
Anbieter `none`; Speicher regelt weiter `QUOTA_BYTES`.

Gehostet setzt der Server die Grenzen der geltenden Stufe durch und antwortet mit **HTTP 402**
`{ "code": "limit", "error": "Free erlaubt 2 Geräte – Upgrade unter Abo" }`. Geprüft werden neue Geräte und
Speicher (ersetzt dann `QUOTA_BYTES`; zählt beim Besitzer des Bereichs), Teilen, Links, Organisationen und Plätze über
`LimitChecker.check(konto, art, bereichOderOrg?)`; Plätze zählen beim zahlenden Konto der Organisation.

**Herabstufung ohne Datenverlust:** Gilt wieder `free` (Kündigung abgelaufen, Schonfrist vorbei), bleibt alles
erhalten. Liegt das Konto über einer Grenze, ist es **nur lesend**: Lesen, Feed und Export gehen, neues Schreiben und
Hochladen in seine Bereiche lehnt der Server mit 402 ab – Meldung z. B. „Nur lesen: 1,3 GB belegt, Free erlaubt 1 GB –
Lesen und Export gehen weiter. Platz freigeben oder Upgrade unter Abo“. Verdichten, das nicht wächst, geht weiter (so
gibt die App Platz frei). `GET /v1/billing` meldet den Zustand in `readOnly` und den Grund in `downgraded`.

### Werte und wohin sie gehören

| Variable | Standard | Bedeutung |
|---|---|---|
| `BILLING_PROVIDER` | Entwicklung `mock`, Produktion `none` | `mock` (Attrappe), `stripe` oder `none` (kein Abo, alle bleiben auf `free`) |
| `TIERS_JSON` | Standard (unten) | Stufen als JSON-Liste: `{ tier, name, priceMonthly, priceYearly?, currency, perSeat?, limits: { devices, storageBytes, shareMembers, links, orgs, seats, fileBytes }, stripePriceMonthly?, stripePriceYearly? }`; `null` = unbegrenzt bzw. „auf Anfrage“, Preise in Währungseinheiten (6 = 6 €); fehlt `priceYearly`, wird er aus Monatspreis und Jahresrabatt berechnet; `free` ist Pflicht |
| `TIERS_FILE` | – | Pfad zu einer Datei mit demselben JSON (z. B. als Volume/Secret eingehängt); gilt, wenn `TIERS_JSON` fehlt |
| `BILLING_YEARLY_DISCOUNT_PERCENT` | 16,67 (2 Monate gratis) | Rabatt bei jährlicher Zahlung, 0 bis unter 100 |
| `BILLING_GRACE_DAYS` | 7 | Schonfrist nach fehlgeschlagener Zahlung (0–60 Tage), danach gilt `free` |
| `BILLING_PRORATION` | `always_invoice` | Plätze ändern: sofort anteilig abrechnen, `create_prorations` (mit der nächsten Rechnung) oder `none` |
| `BILLING_MOCK_SECRET` | zufällig je Start | HMAC-Schlüssel der Attrappe für ihre Webhooks |
| `BILLING_MOCK_UNSAFE` | – | erlaubt die Attrappe trotz `NODE_ENV=production` (nur Staging – sie schaltet Stufen ohne Zahlung frei) |
| `STRIPE_SECRET_KEY` | – | Geheimschlüssel; nur `sk_test_…`/`rk_test_…` werden angenommen, alles andere bricht den Start ab |
| `STRIPE_LIVE` | – | `true` erlaubt einen Schlüssel, der kein Testschlüssel ist |
| `STRIPE_WEBHOOK_SECRET` | – | Signatur-Geheimnis des Webhook-Endpunkts (`whsec_…`) |
| `STRIPE_AUTOMATIC_TAX` | aus | `true`: EU-Umsatzsteuer über Stripe Tax (`automatic_tax`), Rechnungsadresse und USt-IdNr. im Checkout |
| `PUBLIC_URL` | aus der Anfrage | öffentliche Adresse für Rücksprung-Links; mit `NODE_ENV=production`, `HOSTED=true` und Abo-Anbieter Pflicht |

Preis-IDs (`price_…`) stehen je Stufe in `TIERS_JSON`/`TIERS_FILE` (`stripePriceMonthly`, `stripePriceYearly`). Beispiel:

```json
[
  { "tier": "free", "name": "Free", "priceMonthly": 0, "currency": "EUR",
    "limits": { "devices": 2, "storageBytes": 1073741824, "shareMembers": 3, "links": 3, "orgs": false, "seats": null } },
  { "tier": "pro", "name": "Pro", "priceMonthly": 6, "currency": "EUR",
    "stripePriceMonthly": "price_…", "stripePriceYearly": "price_…",
    "limits": { "devices": null, "storageBytes": 53687091200, "shareMembers": null, "links": 50, "orgs": false, "seats": null } },
  { "tier": "team", "name": "Team", "priceMonthly": 10, "currency": "EUR", "perSeat": true,
    "stripePriceMonthly": "price_…", "stripePriceYearly": "price_…",
    "limits": { "devices": null, "storageBytes": 53687091200, "shareMembers": null, "links": 50, "orgs": true, "seats": 10 } }
]
```

Standard ohne `TIERS_JSON`: **Free** 2 Geräte, 1 GB, Dateien bis 100 MB, Teilen mit 3 Personen je Bereich, 3 Links, keine Organisationen ·
**Pro** 6 €/Monat (60 €/Jahr) Geräte unbegrenzt, 50 GB, Teilen unbegrenzt, 50 Links · **Team** 10 € je Platz und Monat
(100 €/Jahr) wie Pro plus Organisationen, Plätze wie gebucht (höchstens 10) · **Enterprise** ohne Grenzen, auf Anfrage.

### Endpunkte

Vertrag in `packages/protocol/src/wire-share.ts` (`BillingWire`, `InvoiceWire`):

| Aufruf | Wirkung |
|---|---|
| `GET /v1/billing` | Stufe, Status, `renewsAt` (Periodenende), `interval`, `seats`, `cancelAtPeriodEnd`, `graceUntil`, `downgraded`, `readOnly`, Grenzen, Nutzung, Stufen |
| `POST /v1/billing/checkout` `{ tier, interval, seats? }` | Zahlungsseite → `{ url }`; `seats` nur bei Stufen je Platz (Standard: belegte Plätze der eigenen Organisation). Neben einem laufenden Abo 409 – Wechsel über das Portal |
| `POST /v1/billing/portal` | Verwaltungsseite (Zahlungsart, Adresse, Rechnungen, Stufenwechsel) → `{ url }` |
| `POST /v1/billing/seats` `{ seats }` | Plätze ändern, anteilig abgerechnet; nicht unter die belegten Plätze |
| `POST /v1/billing/cancel` / `resume` | Kündigung zum Periodenende setzen / zurücknehmen; bis zum Ende gilt die Stufe |
| `GET /v1/billing/invoices` | Rechnungen, neueste zuerst (Beträge in Cent, Link zur Rechnung beim Anbieter) |
| `POST /v1/billing/webhook` | vom Anbieter, ohne Anmeldung, Signatur über den Rohbody |
| `GET /billing/return?status=…` | Rücksprungseite nach Checkout/Portal |

Zustandsänderungen kommen **nur über den Webhook** in die Datenbank, auch die vom Server selbst angestoßenen (Plätze,
Kündigung). Jedes Ereignis wird je Anbieter und ID genau einmal verarbeitet (`billing_events`); ältere Ereignisse als
das zuletzt angewandte werden verworfen, ein gekündigtes Abo lebt nicht wieder auf. Rechnungen ohne Konto-Metadaten
werden über die Abo-Kennung zugeordnet. Nach jeder Änderung bekommt das Konto die Live-Meldung `{ "type": "billing" }`.

**Schonfrist:** Die erste fehlgeschlagene Zahlung setzt `past_due` und `graceUntil = jetzt + BILLING_GRACE_DAYS`;
weitere Fehlschläge verlängern sie nicht. Bis dahin gilt die Stufe, danach `free` (`downgraded.reason = grace_expired`),
ohne Abfrage-Job – der Server rechnet es bei jeder Anfrage aus. Eine erfolgreiche Zahlung stellt die Stufe wieder her.
Ebenso gilt nach einer Kündigung ab dem Periodenende `free`, auch wenn die Abschluss-Meldung des Anbieters fehlt.

### Testmodus

**Attrappe** (`BILLING_PROVIDER=mock`): Checkout und Portal zeigen unter `/billing/mock/<id>` eine Seite
„Testzahlung – es fließt kein Geld“: *Bezahlen*/*Abbrechen* bzw. *Zum Periodenende kündigen*, *Kündigung zurücknehmen*,
*Zahlung scheitern lassen*, *Offene Zahlung begleichen*. Jeder Klick erzeugt ein Ereignis samt Rechnung, signiert es wie
Stripe (`t=…,v1=…`, HMAC-SHA256 mit `BILLING_MOCK_SECRET`, Kopf `Alraune-Mock-Signature`) und schickt es im Prozess an
`/v1/billing/webhook` – derselbe Weg wie ein echter Anbieter. Plätze und Kündigung über die API laufen ebenso.

**Stripe** (`BILLING_PROVIDER=stripe`): Aufrufe über eine dünne HTTP-Schicht (`src/billing/stripe-api.ts`, kein SDK,
feste API-Version, Idempotenz-Schlüssel): Checkout Session (`mode=subscription`, Preis-ID und Menge, `client_reference_id`,
Metadaten an Session und Abo, optional `automatic_tax`), Kundenportal, Abo ändern (`items[0][quantity]` mit
`proration_behavior`, `cancel_at_period_end`). Abgebildete Ereignisse: `checkout.session.completed`,
`customer.subscription.created/updated/deleted` (Stufe aus der Preis-ID, sonst `metadata.tier`), `invoice.paid`,
`invoice.payment_succeeded`, `invoice.payment_failed`. Getestet ausschließlich gegen einen lokalen Nachbau
(`test/fake-stripe.ts`), nie gegen Stripe.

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
