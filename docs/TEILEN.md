# Teilen und Abgleichen

Stand: Phase 1 von 4 (18. Dezember 2026). Technik und Schlüssel: [KRYPTO.md](KRYPTO.md). Server: [server/README.md](../server/README.md).

## Grundsatz

Die App braucht keinen Server. Standard ist **Nur lokal**: kein Konto, keine Verbindung, kein Schlüssel-Dialog beim Start –
genau das Verhalten von vorher. Teilen und Abgleichen sind immer eine bewusste Entscheidung, Projekt für Projekt.

## Speicherort für Geteiltes

Einstellungen → **Speicherort & Schlüssel**:

| Wahl | Was passiert |
|---|---|
| Nur lokal | Nichts verlässt das Gerät. |
| Nur Speicher | Eigene Geräte über einen Ordner (iCloud Drive, Dropbox, Netzlaufwerk) oder einen S3-Bucket. Kein Server, kein Konto. |
| Eigener Server | Ein selbst betriebener Sync-Server (Docker, `server/`). Ohne Grenzen, alle Funktionen. |
| Alraune Cloud | Dieselbe Technik als Abo-Dienst. Adresse zentral in `src/shared/cloud.ts` (`CLOUD_URL_DEFAULT` = `https://cloud.alraune.work`, Bezahlen vorerst über die Stripe-Sandbox); ohne Adresse wäre der Knopf sichtbar, aber gesperrt. `LEITSTAND_CLOUD_URL` (Tests, lokale Cloud) ersetzt die Adresse. Ablauf: Anmelden wie beim eigenen Server, Stufe unter „Konto“, „Upgrade“/„Konto verwalten“ öffnen die Konto-Seiten des Servers im Browser, schon angemeldet. |

Zurück auf **Nur lokal** trennt die Verbindung und vergisst Konto, Schlüssel und Abgleich-Stand auf diesem Gerät.
Projekte, Chats und Nachrichten bleiben vollständig erhalten.

### Nur Speicher

1. **Nur Speicher** → **Ordner wählen …** (oder S3: Adresse, Region, Bucket, Zugang). Die App legt darin
   `alraune-store-v1` an.
2. Erstes Gerät: **Schlüssel erzeugen**, 24 Wörter, drei zur Kontrolle. Projekte einschalten.
3. Weiteres Gerät: denselben Ordner wählen, dann **koppeln** (Text oder QR auf dem ersten Gerät einfügen, Code
   vergleichen) oder die 24 Wörter eingeben.

Kann: eigene Geräte abgleichen – Projekte, Chats, Docs, Designs, Whiteboards, angehängte Dateien –, Ende-zu-Ende
verschlüsselt. Kann nicht: mit anderen Personen teilen, Rechte, Organisationen, Links, live gleichzeitig bearbeiten.
Änderungen kommen an, sobald der Cloud-Dienst sie auf das andere Gerät gebracht hat und die App nachsieht (einstellbar
15 s bis 15 min, sofort beim Öffnen). Technik und Grenzen: KRYPTO.md „Nur Speicher“.

**Umzug**: Beim Wechsel des Speicherorts bleiben die eingeschalteten Projekte gemerkt und werden am neuen Ort wieder
eingeschaltet, auch über einen Zwischenstopp bei „Nur lokal“. Der alte Speicher bleibt unangetastet; ein Hinweis bietet
**Alten Speicher leeren** (mit Rückfrage) oder **Behalten** an. Leeren gibt es nur für einen alten Ordner/Bucket, in
dem dieses Gerät eingetragen war, nicht für einen alten Server. Einen direkten Wechsel Ordner ↔ S3 gibt es nicht: erst
**Nur lokal**, dann den neuen Ort (steht so auch unter „Speicher“). Am neuen Ort gibt es einen neuen Schlüssel (neue 24
Wörter); die anderen Geräte koppeln sich dort neu.

WebDAV gibt es (noch) nicht als eigenes Ziel. Ein per Finder/Nextcloud-Client eingebundenes WebDAV-Laufwerk geht als
Ordner. Begründung im Prüfbericht (GEPRUEFT.md).

## Ablauf für eine Person (Phase 1)

1. Server-Adresse eintragen, **Verbinden**.
2. E-Mail-Adresse, Anmeldecode aus der Mail (beim eigenen Server ohne Mailversand steht er im Server-Log).
3. **Schlüssel erzeugen**: 24 Wörter. Aufschreiben oder als PDF sichern, dann drei davon zur Kontrolle eingeben.
   Danach liegen die Wörter nirgends mehr – weder in der App noch auf dem Server.
4. Projekte einzeln einschalten. Mit geht: Projekt, Chats, Nachrichten, Docs, Designs, Whiteboards und Dateien, die ausdrücklich an eine eigene
   Nachricht gehängt wurden (verschlüsselt, in Teilen zu 4 MB, ohne feste Größengrenze der App; gehostet gilt die Grenze
   der Stufe, z. B. Free 100 MB je Datei, beim eigenen Server nur ein gesetztes `BLOB_MAX_BYTES`). Nie dabei: Dateien aus den Ordnern, Logins,
   Schlüssel, lokale Pfade.
5. Weiteres Gerät: anmelden, dann **koppeln** (QR oder Text vom neuen Gerät auf dem alten einfügen, sechsstelligen Code
   vergleichen, bestätigen) oder mit den 24 Wörtern wiederherstellen.

Auf dem anderen Gerät landet ein abgeglichenes Projekt unter `<Datenordner>/geteilt/<id>`, weil der Ordner des ersten
Geräts dort nicht existiert.

## Was der Server sieht

E-Mail-Adresse, Gerätenamen (z. B. „MacBook“ – lesbar, damit die Geräteliste ohne Schlüssel funktioniert), Anzahl und
Größe der Einträge und angehängten Dateien, Zeitpunkte. Keine Titel, keine Inhalte, keine Dateinamen, keine Pfade. Der Ende-zu-Ende-Test prüft das an der rohen Server-Datenbank.

## Grenzen in Phase 1

- Docs, Designs und Whiteboards bearbeiten mehrere Personen gleichzeitig ohne Verlust (Yjs, siehe KRYPTO.md
  „Gleichzeitiges Bearbeiten“): Text zeichengenau, Boards und Elemente je Stück. Jeder eingetroffene Stand wird eine
  neue Version; Doc-Editor, Design-Editor und Whiteboard zeigen „Gerade auch bearbeitet von …“ und führen beim Speichern
  auf überholtem Stand zusammen (bei Kollision am selben Element mit Hinweis, welche Fassung gilt). Grenzen dort.
- Ändern zwei Geräte denselben Thread oder dasselbe Projekt, bevor sie abgeglichen haben, gewinnt die zuletzt
  hochgeladene Fassung als Ganzes (keine Zusammenführung einzelner Felder). Eine noch nicht hochgeladene eigene
  Änderung wird nie von außen überschrieben.
- Die Reihenfolge stützt sich auf die Uhr des hochladenden Geräts, aber je Datensatz immer aufsteigend: eine neue
  Fassung bekommt mindestens den Zeitpunkt der hier bekannten plus 1 ms. Geht eine Uhr Stunden oder Tage nach, gewinnt
  ihre Änderung trotzdem gegen das, was sie ersetzt; geht eine Uhr vor, übernehmen die anderen ihre späteren Änderungen
  weiter (nur Zeitpunkte mehr als 400 Tage voraus zählen als „jetzt“). Nur bei wirklich gleichzeitigen Änderungen an
  demselben Datensatz entscheidet die falsch gehende Uhr.
- Uhr und Server: Abläufe, die der Server prüft (Anmeldung über das Firmenkonto, Ablauf von Lese-Links, Nachweis des
  Notfall-Zugangs), rechnet die App über die Uhr des Servers (Date-Kopf der Antworten). Ein S3-Speicher („Nur
  Speicher“) lehnt Signaturen einer falsch gehenden Uhr ab; die App lernt dann seine Uhr aus der Ablehnung und versucht
  es einmal neu, sonst sagt die Meldung, dass die Uhr des Geräts falsch geht.
- Robustheit (Abbruch, Server-Neustart, volle Platte, sehr große Projekte): docs/GEPRUEFT.md, Abschnitt Robustheit.
- Der Laufstatus eines Threads bleibt auf dem Gerät, auf dem er läuft.
- Anhänge haben keine feste Größengrenze; sie gehen verschlüsselt in Teilen zu 4 MB. Grenzen gibt es nur: beim gehosteten
  Dienst je Stufe (Free 100 MB je Datei), technisch 10 000 Teile je Datei (gut 40 GB), beim Server höchstens 3000
  hochgeladene Teile je Konto und 10 Minuten (rund 12 GB – bremst nur Missbrauch, mit `RATE_LIMITS=false` aus). Keine
  Anhänge, sondern Anzeige- bzw. Werkzeuggrenzen, weil diese Dinge ganz im Arbeitsspeicher liegen: Bildvorschau bis
  12 MB (größere Bilder öffnen ohne Vorschau), Seitenzahl nur bei PDFs bis 50 MB, Bilder aus Werkzeug-Ergebnissen der
  Harness bis 10 MB (kommen als Base64 im Ausgabestrom), Dateien der Bibliothek bis 50 MB, Bilder in Designs bis 30 MB
  je Datei (200 Dateien, 200 MB je Design), mitgenommene Nebendateien einer HTML-Seite bis 50 MB je Version.
- Bei jedem Abgleich wird jeder Datensatz eines Projekts geprüft; gemessen bei 300 Threads und 20 003 Nachrichten: 0,15 s
  (SQLite) bzw. 0,3 s (Postgres) für einen Abgleich ohne Änderung (siehe GEPRUEFT.md, Robustheit).

## Bezahlmodell (Phase 3)

Begrenzt wird nur beim gehosteten Dienst, nie im Code: Selbst betrieben gibt es alles. Preise stehen in der
Konfiguration des Dienstes (Werte: `server/README.md`, Abschnitt „Stufen und Bezahlen“).

| Stufe | Preis (Standard) | Umfang |
|---|---|---|
| Free | kostenlos | 2 Geräte, 1 GB, Dateien bis 100 MB, Teilen mit 3 Personen je Bereich, 3 Links |
| Pro | 6 €/Monat, jährlich 2 Monate gratis | Geräte und Teilen unbegrenzt, 50 GB, 50 Links |
| Team | 10 € je Platz und Monat, jährlich 2 Monate gratis | wie Pro plus Organisationen, Plätze wie gebucht |
| Enterprise | auf Anfrage | ohne Grenzen |

- **Plätze** (Team): beim Buchen so viele wie die eigene Organisation belegt; Änderung in Einstellungen → Abo,
  anteilig für den Rest der Periode berechnet (weniger Plätze als Guthaben), mit Preis-Vorschau. Nicht unter die belegten
  Plätze. Sind alle gebuchten Plätze belegt, nennt die Einladung genau das („weitere Plätze unter Abo“) statt eines Upgrades.
- **Kündigung** wirkt zum Periodenende; bis dahin gilt die Stufe, die Kündigung lässt sich zurücknehmen.
- **Fehlgeschlagene Zahlung:** Stufe gilt in einer Schonfrist weiter (Standard 7 Tage, Hinweis mit Datum in der App),
  danach Free, bis die Zahlung beglichen ist.
- **Herabstufung ohne Datenverlust:** Über den Grenzen von Free ist das Konto nur lesend – Lesen und Export gehen,
  Neues schreiben oder hochladen nicht (klare Meldung in der App). Platz freigeben oder wieder buchen hebt das auf.
- **Rechnungen** in Einstellungen → Abo; EU-Umsatzsteuer über Stripe Tax als Schalter.
- Zahlungsanbieter hinter einer Schnittstelle: vollständig gegen eine Attrappe; die Stripe-Anbindung ist gebaut und
  gegen einen lokalen Nachbau getestet, aber nie gegen Stripe selbst gelaufen.
- **Größte Datei** je Stufe (`limits.fileBytes`, Standard Free 100 MB, sonst nur die Server-Grenze); maßgeblich ist wie
  beim Speicher die Stufe der Besitzer des Bereichs.
- **Versionsverträglichkeit** App ↔ Server: zu alte Apps bekommen „Bitte … aktualisieren“, zu alte Server „Der Server ist
  älter …“ (server/README.md, Abschnitt Betrieb).

## Lizenzen

App und Protokoll-Paket: Apache 2.0 (`LICENSE`, `packages/protocol/LICENSE`). Server: AGPL 3.0 (`server/LICENSE`).

## Phasen

| Phase | Inhalt | Stand |
|---|---|---|
| 1 | Schlüssel, Abgleich für eine Person, Server im Docker, Speicherort-Einstellung | gebaut |
| 2 | Teilen mit Personen und per Link (Schlüssel nach `#`), Sicherheitscode | gebaut |
| 3 | Gehostete Stufen, Abo-Seite, Zahlungsattrappe; Plätze, Kündigung zum Periodenende, Schonfrist, Nur-Lesen, Rechnungen; Stripe gegen lokalen Nachbau (ohne Konto) | gebaut |
| 4 | Organisationen: Rollen, Teams, Einladen, Entfernen mit Schlüsselwechsel, Notfall-Zugang, Richtlinien | gebaut |

Nachgezogen: Projekt in eine Organisation verschieben und zurück (Teilen-Dialog, Einstellungen → Organisation),
Wiederherstellungs-Kit als PDF und Wiederherstellen mit 24 Wörtern auf einem neuen Gerät, Notfall-Zugang der
Organisation in 3 Teilen (2 genügen) – mit 2 Teilen bekommt ein (neues oder verbliebenes) Admin-Konto wieder die
Schlüssel der Organisation, auch wenn der Besitzer weg ist; die Notfall-Identität ist vom Besitzer signiert, Admin-Geräte
prüfen das, bevor sie ihr Schlüssel geben –, Autor an fremden Nachrichten mit Signatur, „Mit mir geteilt“ in der Seitenleiste,
Teilen-Knopf in Projekt, Thread und Artefakt, Thread als Kopie per Link, Hinweis auf lokale Dateien, Zustand „wartet auf
Freigabe“, Lese-Links mit Passwort, Web-Ansicht mit Markdown (hell/dunkel, mobil ohne seitliches Scrollen),
Ablauf von Links nachträglich änderbar (abgelaufen: 410, Web-Ansicht „Link abgelaufen“, Inhalt wird entfernt),
„Aus Link übernehmen“ (Seite „Mit mir geteilt“, auch ohne Konto: Link → eigenes, unabhängiges Projekt), Rolle Gast, Richtlinie „Erlaubte Harnesses“, Anmeldung mit Firmenkonto (OIDC) am
eigenen Server, angehängte Dateien verschlüsselt in Teilen über den Server (Ordner oder S3/MinIO; Wiederaufnahme,
Abbrechen, Wiederholen; Ablauf und Grenzen in `docs/KRYPTO.md`, Betrieb in `server/README.md`).

Härtung (Sicherheitsbefunde): Firmenkonto-Anmeldung per eingetipptem Code statt Klick auf „Bestätigen“ (5 Versuche,
Ablauf 10 Minuten), laufende Anmeldungen in der Server-Datenbank (überstehen einen Neustart), `OIDC_TRUST_UNVERIFIED_EMAIL`
nur mit `OIDC_ALLOWED_DOMAINS`, S3-Endpunkt nur https (außer localhost) und geprüftes Präfix, Gäste legen keine Links
an (Server und App) und Links herabgestufter Mitglieder ruhen, Wortlaut „Erlaubte Harnesses“ als Regel für die Apps
statt Sperre.

Nachgezogen: gleichzeitiges Bearbeiten von Docs, Designs und Whiteboards (Yjs, verdichtetes Log). Notfall-Zugang auch
mit den vollen 24 Wörtern übernehmen (`org.restoreRecoveryWords`, Tipphilfe wie bei den Teilen). Lese-Links direkt in der
App öffnen: Web-Ansicht „In Alraune öffnen“ → `alraune://link/<https|http>/<server>[/pfad]/l/<id>#<schlüssel>` →
„Mit mir geteilt“ mit vorausgefüllter Adresse; übernommen wird erst mit „Übernehmen“ (`src/main/app-link.ts`).
Registriert wird das Schema nur im Paket (electron-builder `protocols`), nie zur Laufzeit – Entwicklungs- und
Test-Instanzen lenken die Links der installierten App nicht um. „Abbrechen“ der Firmenkonto-Anmeldung beendet den Vorgang
auch auf dem Server (`POST /v1/auth/oidc/cancel`). Werkzeug-Bilder werden mit dem Projekt gelöscht. Übertragungen in der Oberfläche (`src/renderer/src/components/sync/Transfers.tsx`, Logik in
`src/shared/transfers.ts`): an der Nachricht je Datei eine Zeile mit Zustand (wartet, lädt hoch/herunter x %, wird
geprüft, hochgeladen/geholt, abgebrochen, fehlgeschlagen mit Grund in Alltagssprache) und Abbrechen/Wiederholen; noch nicht
geholte Dateien von anderswo als Platzhalter „wird geholt“ – Pfade des anderen Geräts erscheinen dann nicht mehr als
Kachel. Übersicht unter Einstellungen → Speicherort & Schlüssel → Übertragungen (dazu die in den letzten zehn Minuten
fertigen). Live über das Ereignis `sync.transfers` (gedrosselt, kein Abfragen). Abo-Seite: „Speicher beim Server“
gegen die Grenze der Stufe, aufgeteilt in Projekte/Nachrichten und angehängte Dateien.

Alraune Cloud lokal betriebsfertig (`server/deploy/compose.cloud.yml`, Start `server/deploy/cloud-up.sh`): Sync-Server
gehostet, Postgres, MinIO (S3), Mailpit, Caddy mit TLS. Konto-Seiten im Web unter `/konto`: Anmelden per E-Mail-Link
oder Passkey, Abo ansehen/wechseln (Billing-Routen, Attrappe), Rechnungen,
Organisation und Sitze, Passkeys verwalten, Server-Daten als ZIP exportieren (Chiffrat), Konto löschen (mit Karenzzeit, Standard 14 Tage,
`ACCOUNT_DELETE_GRACE_DAYS`, 0 = sofort: vormerken sperrt das Konto für die App – klare Meldung mit Datum, kein
Dauer-Abgleich –, „Löschen zurücknehmen“ auf den Konto-Seiten, endgültig löscht der Aufräum-Lauf; Mails beim
Vormerken, Zurücknehmen und Löschen; Übergabe nötig bei Organisationen/Bereichen mit anderen Mitgliedern; ein
laufendes Abo erst zum Periodenende kündigen). Die App öffnet die Seiten per
Einmal-Link (`POST /v1/web/auth/handoff`); Test-Instanzen (`LEITSTAND_TEST=1`) öffnen nie einen Browser, sondern
schreiben die Adresse ins Log bzw. nach `LEITSTAND_OPEN_LOG` (`src/main/external.ts`). Betrieb in `server/README.md`.

Design-Dateien: Bilder, Schriften und andere Dateien von Designs gehen beim gemeinsamen Bearbeiten mit – Ende-zu-Ende
verschlüsselt über den Blob-Weg der Anhänge, im Yjs-Inhalt nur Verweise, gleicher Inhalt nur einmal, bis zum Eintreffen
ein Platzhalter im Board, Übertragungen in der Übersicht (KRYPTO.md „Dateien von Designs“). Lokales Bearbeiten nimmt
die Dateien jetzt auch in die neue Version mit (vorher gingen sie beim nächsten Speichern verloren).

Lese-Links mit Docs und Designs: Beim Anlegen wählbar „Ganzes Projekt“ (Threads, Docs, Designs), ein Thread, ein Doc
oder ein Design (`share.linkTargets`, Auswahl `LinkTarget.tsx`; Ziel merkt sich nur das anlegende Gerät). Die
Momentaufnahme trägt Docs als Markdown und Designs als Manifest-Auszug + Board-HTML (`src/main/sync/link-content.ts`);
eigene Bilder der Boards bis zu Grenzen eingebettet, sonst Platzhalter (Grenzen in `docs/KRYPTO.md`). Web-Ansicht: Docs
als Markdown, Designs als Kacheln mit Board-Namen, Klick zeigt das Board verkleinert – nur in `<iframe sandbox>` ohne
Skripte und ohne gleichen Origin (`server/web/board-frame.js`). „Aus Link übernehmen“ legt Docs (Version von „link“,
im Verlauf „Aus Link übernommen – fremder Inhalt“) und Designs (Quelle „Link“, Version von „link“) mit an.

Lese-Link für ein einzelnes Artefakt oder Doc direkt aus dessen Kopf: Knopf „Link“ (im Artefakt auch Titel-Menü
„Lese-Link kopieren …“) öffnet einen kleinen Dialog (`components/share/ArtifactLink.tsx`): Ablauf, optional Passwort,
„Link folgt der neuesten Version“ (Standard aus), „Link anlegen und kopieren“; darunter die Links dieses Geräts für dieses
Stück (kopieren, aktualisieren, Ablauf ändern, löschen). Nur wer Links anlegen darf (`canCreateLinks`) und nicht per
„Rechte je Artefakt“ eingeschränkt ist. Aus „Ohne Projekt“ hängt der Link an der eigenen Hülle des Stücks (kein
Verschieben mehr; „Einzelne Stücke teilen“ unten). Ziel `{ kind: 'artifact', id }`: Designs ergeben wie
bisher `scope: 'design'`, alle anderen Arten `scope: 'artifact'` (`src/main/sync/link-artifact.ts`): HTML-Seite ohne
design.json (eigene Stylesheets und Bilder eingebettet; Skripte je nach Option, siehe unten), Markdown, PDF, Bild (png/jpg/gif/webp/avif/svg),
Textdatei (csv, json, txt, Code …). Andere Dateien (z. B. .docx) und verlinkte Adressen lehnt der Dialog mit Begründung
ab. Web-Ansicht: Seite im abgeschotteten Rahmen (mit oder ohne Skripte, siehe unten), Markdown wie Docs, Text als `<pre>`, Bild als `data:`, PDF im
`blob:`-Rahmen mit dem Betrachter des Browsers plus „Herunterladen“ (Browser ohne eingebetteten Betrachter, z. B. Android).
„Aus Link übernehmen“ nur für Markdown (wird ein Doc); Seiten, PDFs und Bilder bleiben Ansicht.
„Skripte ausführen“ (Option pro Link, Standard an, im Lese-Link-Dialog des Artefakts und im Teilen-Dialog): Seiten ohne
Live-Laufzeit und Boards von Designs laufen im Link wie in der App – ein Rechner rechnet, Schalter schalten. Sie laufen
im Rahmen mit nur `allow-scripts` und eigener CSP, Bibliotheken und Netz über https wie in der App (Einzelheiten und Bedrohungsmodell in KRYPTO.md, „Seiten
und Boards mit Skripten im Lese-Link“); die Web-Ansicht sagt „Interaktiv wie in der App“. Server-Fähigkeit
`link-scripts`. Option aus: wie bisher ohne Skripte.
Live-Seiten und Skriptseiten ohne Option: In den Link kommt der fertig gerenderte Stand ohne Skripte mit Hinweis „Stand von …“. Seiten mit
Live-Laufzeit (`alraune.json`, Daten aus Connectors) liefert die geöffnete Vorschau über die Brücke (`postMessage`,
`runtime/page-snapshot.ts`, die Seite bleibt ohne same-origin) – der Dialog warnt, dass damit Connector-Daten nach außen
gehen; ohne offene Vorschau der Aufbau ohne Skripte. Skriptseiten ohne Live-Laufzeit (nur bei Option aus) rendert die App unsichtbar
(`sync/links-render.ts`, wie die Miniaturen). „Link folgt der neuesten Version“: Das anlegende Gerät lädt bei einer neuen
Version des Artefakts bzw. Docs selbst unter derselben Adresse hoch, nur wenn sich der Inhalt geändert hat (Prüfsumme
ohne Zeitpunkte); Live-Seiten nur, solange ihre Vorschau offen ist, höchstens alle 15 Minuten. Ältere Server ohne die
Fähigkeit `artifact-links` (`/v1/info`): die App legt keinen solchen Link an und sagt, dass der Server zu alt ist; ältere
Apps lehnen einen solchen Link beim Übernehmen mit „Unbekanntes Format“ ab.

Rechte je Artefakt: eigener Abschnitt unten.

Offen (Cloud): Domain und Betrieb (DNS, echter SMTP, S3 mit TLS, Sicherungen, Stripe-Konto), Rechtstexte,
Export über 4 GiB (ZIP64), Aufbewahrungsfrist der Sicherungen (bestimmt, wann ein gelöschtes Konto auch dort weg ist).

Offen (Teilen): Lesen einzelner Artefakte innerhalb eines Projekts einschränken (geht kryptografisch nicht, siehe unten); Entferntes Mitglied: der Hinweis zeigt nicht, wer entfernt hat; im Abgleich gelöschte Design-Dateien bleiben als Blob beim Server; ein offenes Board lädt ein eingetroffenes Bild erst beim nächsten Öffnen neu. Links: Anhänge gehen
nicht mit; Bilder in Designs nur bis zu den Grenzen (darüber Platzhalter), Bilder in Docs gar nicht; Seiten und Boards
mit Skripten laufen im Link wie in der App (mit Bibliotheken und Netz über https), Live-Seiten nur als Stand; Dateien über 2,2 MB (PDF, Bilder)
gehen als Lese-Link nicht, Live-Seiten folgen nur bei geöffneter Vorschau; „In Alraune öffnen“ wirkt erst mit installierter, gepackter App (ohne sie
passiert beim Klick nichts – dann Adresse kopieren); übernommene Threads tragen keine Harness-Sitzung mit.

## Rechte je Artefakt

Im Kopf eines Docs (Docs-Ansicht) und eines Designs oder Whiteboards (Artefakt-Seite) steht in geteilten Projekten
**Rechte**. Besitzer und Admins legen dort je Mitglied oder für „Alle mit Schreibrecht“ fest: **Wie im Projekt**,
**Nur kommentieren** oder **Nur lesen**. Besitzer und Admins selbst sind nicht einschränkbar; wer im Projekt ohnehin nur
liest, braucht nichts. Eingeschränkte sehen im Editor „Nur lesen“/„Nur kommentieren“, der Editor ist schreibgeschützt,
Speichern (auch durch einen Agenten) wird abgelehnt.

Ehrlich: Eingeschränkt wird nur das **Bearbeiten** – der Server nimmt Änderungen an diesem Artefakt nicht an. **Lesen**
kann jedes Mitglied des Projekts weiterhin, denn alle haben denselben Schlüssel. Wer nur ein bestimmtes Artefakt sehen
soll (z. B. ein Gast), bekommt einen Lese-Link oder ein eigenes Projekt, in dem nur dieses Artefakt liegt. Der Dialog
sagt das so. „Nur kommentieren“ erlaubt Kommentare, Antworten und Erledigen (Pins im Design, Kommentare im Doc),
„Nur lesen“ auch das nicht. Technik und Grenzen: [KRYPTO.md](KRYPTO.md) „Rechte je Artefakt“.

## Kommentare

Kommentare an Docs (Zitat), Designs (Pins auf Boards), Whiteboards (Pins auf der Leinwand) und einfachen Seiten
(Pins auf HTML-Seiten, Markdown und PDFs) samt Antworten und Erledigt-Status gehen in abgeglichenen Projekten mit – zu den eigenen Geräten (auch „Nur Speicher“) und in geteilten Projekten zu allen Mitgliedern. Kommentare
anderer zeigen deren E-Mail, eigene „Du“. Ändern kann nur der Autor; löschen der Autor und Besitzer/Admins (mit
Rückfrage, für alle). Was andere kommentieren, geht nicht an die eigene Harness – nur eigene Kommentare werden wie
bisher an Thread bzw. Projekt-Chat geschickt; `design_comments` kennzeichnet fremde mit „von Mitglied …“.
Mitglieder mit der Rolle „Kommentieren“ (oder Gast) im Projekt kommentieren jedes Doc/Design, bearbeiten aber keins;
Leser kommentieren nicht. Technik: [KRYPTO.md](KRYPTO.md) „Kommentare an Docs und Designs“.

**Whiteboards** haben dasselbe Kommentar-Werkzeug wie der Design-Editor (Taste C, Klick auf eine Stelle oder ein
Element): der Pin steht an der Stelle auf der Leinwand, auf einem Element merkt er sich dessen ID und Text (für die
Harness) und die Stelle relativ zum Element. Verschiebt oder vergrößert jemand das Element danach – auch auf einem
anderen Gerät –, wandert der Pin mit (gleiche relative Stelle); der Kommentar selbst ändert sich dabei nicht. Wird das
Element gelöscht, bleibt der Pin gedämpft an der zuletzt gesehenen Stelle (nach Neustart: Stelle beim Setzen). Pins
auf leerer Fläche und ältere Pins ohne Versatz bleiben, wo sie sind. Auf Designs hängen Pins am Board: sie wandern mit
dem Board und behalten bei einer Größenänderung ihren Abstand zur oberen linken Ecke (HTML fließt um, skaliert nicht);
einzelne Elemente im Board (`data-ls-id`) verfolgt der Pin nicht. Datenhaltung, Abgleich und Rechte
(„Nur kommentieren“/„Nur lesen“ am Whiteboard) wie bei Design-Pins.

**Einfache Seiten (HTML, Markdown, PDF) gehen jetzt selbst mit – und damit ihre Pins.** Vorher glich der Abgleich nur
Docs und Designs ab (`listLocal`); eine Markdown-Datei, eine einzelne HTML-Seite oder ein PDF gab es beim anderen nicht,
ihre Pins wären also nur geparkt worden und nie angekommen. Weil Markdown und HTML Text sind und PDFs einzelne Dateien,
war das mit vertretbarem Aufwand zu machen: dieselbe Kennung wie ein Design (`design:<artefakt-id>`, also dieselbe
Rechte-Marke und derselbe Server-Weg, keine Server-Änderung), als Yjs-Text (Markdown, HTML; zeichengenau
zusammengeführt) bzw. als ein verschlüsselter Datei-Verweis wie Design-Dateien (PDF). Beim Empfänger entsteht das
Artefakt als neue Version; Pins warten, bis es da ist. Rechte je Artefakt („Rechte“ im Kopf der Seite) gelten auch hier.
Grenzen: HTML-Seiten gehen ohne Nebendateien mit (nur die Seite selbst); Seiten über 2 MB und PDFs über der Dateigrenze
bleiben auf dem Gerät; PDFs nur aus der eigenen Ablage (Versionsordner), Dateinamen nach den Pfadregeln der
Design-Dateien; Bilder und sonstige Dateien gehen weiter nicht mit. Eine Seite überschreibt nie ein Artefakt anderer Art
oder anderen Formats mit derselben ID.

## Bilder aus Werkzeug-Ergebnissen

Bilder aus Werkzeug-Ergebnissen (z. B. Screenshot eines MCP-Servers) liegen als Datei unter
`<Datenordner>/tool-images/<Projekt>/<Thread>/` und hängen als Ergebnis-Datei (`result_files`) am Verlauf. Wie alle
Ergebnis-Dateien bleiben sie auf diesem Rechner: geteilt wird nur der Text, der Hinweis auf lokale Dateien zählt sie mit.
Beim Löschen eines Projekts verschwinden die Bilder seiner Threads mit (auch die eines hereinverschobenen Threads, die
noch im Ordner des alten Projekts liegen); Threads selbst lassen sich nicht einzeln löschen.

Bildformate der Harnesses (geprüft an den lokal installierten Versionen): Claude Code und Grok mit
`streaming-messages-json` liefern Messages-Blöcke `{type:'image', source:{type:'base64',…}}`; Codex 0.178
(`exec --json`, `mcp_tool_call`) reicht die MCP-Blöcke `{type:'image', data, mimeType}` in `result.content` durch;
OpenCode 1.19 macht daraus Datei-Anhänge `{type:'file', mime, url:'data:…;base64,…'}` (auch Ressourcen mit Bild-Blob);
Grok `streaming-json` liefert ACP-Inhalte `{type:'content', content:{type:'image', data, mimeType}}`. Gemini CLI 0.74
gibt in `stream-json` nur den Anzeigetext aus (`[Image: image/png]`) – von dort kommen keine Bilder an.

## Notfall-Zugang einer Organisation

1. Besitzer: Einstellungen → Organisation → Notfall-Zugang → einrichten, 24 Wörter oder 3 Teile (2 genügen) verteilen.
   Die Notfall-Identität wird dabei mit dem Schlüssel des Besitzers signiert.
2. Andere Admin-Geräte nehmen sie nur an, wenn sie dem Besitzer trauen (Sicherheitscode verglichen oder Org-Schlüssel
   von ihm bekommen). Sonst steht dort ein Hinweis, und die Notfall-Identität bekommt von diesem Gerät keine Schlüssel.
3. Besitzer weg: Ein Admin trägt 2 Teile oder die 24 Wörter ein („Zugriff wiederherstellen“). Danach hat sein Konto wieder die
   Schlüssel aller Bereiche, in denen die Notfall-Identität Mitglied ist, die Projekte werden abgeglichen, wartende
   Mitglieder bekommen ihre Schlüssel von seinem Gerät. Der Server sieht dabei nur versiegelte Schlüssel.


Die Kryptografie ist **noch nicht extern geprüft**.

## Bedienung: was beim Durchklicken aufgefallen und geändert ist

- Abgleich vieler Einträge (erster Empfang eines großen geteilten Projekts, erstes Hochladen): kleiner Kreis an der
  Projektzeile der Seitenleiste mit Tooltip „Wird abgeglichen – 1 200 von 3 000 Einträgen“ bzw. „Wird hochgeladen – …“,
  dazu eine Zeile unter Einstellungen → Speicherort & Schlüssel → Abgleich. Erst ab mehr als 200 Einträgen oder wenn ein
  Durchgang länger als 2 s läuft, höchstens vier Meldungen je Sekunde (Ereignis `sync.progress` mit Inhalt, kein
  Nachfragen), ein kleiner Abgleich meldet gar nichts (`src/main/sync/progress.ts`). Gesamtzahl beim Holen vom Server
  (`count=1`); „Nur Speicher“ kennt sie beim Lesen nicht, dort steht „… Einträge übernommen“. Kam die Geschichte eines
  neu übernommenen Projekts schon über den Feed, liest das Nachladen sie still gegen, statt einen zweiten Lauf bei null
  zu beginnen. Messung (300 Fäden, 20 003 Nachrichten, vier Läufe abwechselnd alt/neu, SQLite): kein messbarer
  Unterschied, die Streuung der Läufe ist größer (Empfang alt 10,4–13,2 s, neu 5,6–12,2 s).
- S3-Formular („Nur Speicher“): Fehler beim Verbinden stehen jetzt unter dem Formular und bleiben stehen (vorher ein
  Toast, der die Felder verdeckte und nach Sekunden weg war); die Texte nutzen die Wörter des Formulars („Adresse“,
  „Zugangs-Kennung“ statt „Endpunkt“, „Schlüssel-ID“) und haben keinen widersprüchlichen Vorspann mehr („… kann nicht
  schreiben: Speicher nicht erreichbar“). Rohtexte des Dateisystems beim Verbinden eines Ordners gehen nur ins Log.

- Einladung vor dem Annehmen: Der Name der Organisation ist verschlossen; die Zeile heißt „Einladung von …“ und sagt,
  dass der Name nach dem Annehmen erscheint. Nach dem Annehmen erklärt „Noch kein Zugriff“, mit wem der
  Sicherheitscode zu vergleichen ist.
- „Code stimmt“ beim Admin gibt wartenden Mitgliedern die Schlüssel sofort (vorher erst bei der nächsten Wartung,
  bis zu einer Minute).
- Teilen-Dialog eines Organisations-Projekts: Mitglieder der Organisation sind dort nur sichtbar (verwaltet unter
  Einstellungen → Organisation); die Notfall-Identität erscheint nicht als Person.
- Teilen-Dialog, Abschnitt „Wer Zugriff hat“ (gleich unter dem Stand, `components/share/Access.tsx`): „Nur eingeladene
  Personen“, „Alle in „Organisation““ oder „Team „…““ jeder Organisation, in der man verwaltet. „Alle in …“ legt das
  Projekt in den Bereich der Organisation bzw. des Teams (`org.moveProject`); vor dem Wechsel steht, wer danach Zugriff
  hat und wer ihn verliert. Ersetzt den früheren Abschnitt „Organisation → Verschieben nach“ am Ende des Dialogs. Aus
  Thread und Artefakt gilt das für das ganze Projekt – oder, mit „Nur dieses Stück“, nur für dieses Stück (nächster Punkt).
- Einzelne Stücke teilen (Plan „mehrere Organisationen“, Stufe 1b): Artefakte, Docs und Chats in „Ohne Projekt“ teilt der
  Dialog direkt, ohne Verschieben-Frage – mit Personen (Sicherheitscode, Rollen wie bei Projekten), mit einer
  Organisation oder einem Team und per Lese-Link. Bei Artefakten und Docs in einem Projekt steht oben die Wahl „Ganzes
  Projekt“ / „Nur dieses Stück“; ist das Projekt schon geteilt, ist „Nur dieses Stück“ gesperrt und der Dialog sagt warum.
  Technik: jedes Stück bekommt eine eigene, unsichtbare Hülle mit eigenem Schlüssel (KRYPTO.md „Einzelne Stücke“). Das
  Stück bleibt an seiner Stelle sichtbar; bei Empfängern erscheint es unter „Mit mir geteilt“ (mit Art: Artefakt, Doc,
  Chat; Klick öffnet das Stück) und unter „Ohne Projekt“. Entfernen einer Person wechselt den Schlüssel wie bei
  Projekten. Öffnet man den Dialog und schließt ihn, ohne zu teilen, bleibt alles, wie es war. Teilen und „Lese-Link kopieren …“ gibt es
  auch im Kontextmenü der Bibliothek (Artefakte und Docs) und im „···“ des Inhalts-Panels neben dem Thread (dort das
  gemeinsame Menü `components/hub/artifactMenu.tsx`, dieselben Einträge wie im Titel-Menü der Artefakt-Seite).
  „Nur dieses Stück“ ist auch gesperrt, solange das Projekt auf einem anderen Gerät läuft.
- Übernommene Links mit schon vorhandenem Projektnamen heißen „… (Kopie)“.
- Geteilte Projekte tragen in „Projekte“, „Angepinnt“ und „Letzte Elemente“ ein kleines, gedämpftes Symbol (Personen;
  Gebäude bei Organisationsprojekten) mit Tooltip „Geteilt mit …“ (zwei bis drei Adressen, dann „und N weiteren“),
  „Geteilt von …“ bzw. „Organisation „…““. Quelle ist ein einziger Aufruf `share.badges` für alle Zeilen
  (`src/main/sync/share-badges.ts`): Bereiche höchstens alle 30 s neu, Mitglieder je Bereich zwischengespeichert, bis sich
  Mitgliederzahl oder Schlüsselversion ändern (spätestens 5 min); eigene Änderungen am Teilen leeren den Speicher. Ohne
  Konto, „Nur lokal“ oder ohne Netz: keine Symbole. Offen: Änderungen anderer Personen erscheinen erst nach dem nächsten
  Bereichs-Abruf (bis 30 s nach dem nächsten Neuladen der Liste).
- Entfernt aus einem geteilten Projekt oder einer Organisation: Die lokale Kopie bleibt. Oben im Projekt steht ruhig
  „Nicht mehr geteilt – deine Kopie bleibt auf diesem Gerät, wird aber nicht mehr abgeglichen.“ Erkannt wird das beim
  Abgleich (Bereich fehlt in `/v1/spaces`, oder 404 beim Senden und der Bereich ist danach wirklich weg); die Kennzeichnung
  steht in der Einstellung `sync.lostProjects`. „Als eigenes Projekt behalten“ blendet den Hinweis aus und löst die
  Zuordnung zum alten Bereich (danach gewöhnliches lokales Projekt). Wer wieder aufgenommen wird, gleicht automatisch
  wieder ab, der Hinweis verschwindet. Wer selbst verlässt, bekommt keinen Hinweis.
- Projekt-Chat lädt nur noch neu, wenn er betroffen ist (neue Nachricht oder `chat.changed` vom Abgleich bzw. von
  geholten Anhängen), nicht mehr bei jedem `project.updated` (z. B. jede Design-Version). Gemessen: 20 Design-
  Speicherungen → vorher 20 `chat.list`, jetzt 0.
- Board-Editor: Lädt das Board nach dem Zusammenführen oder einer fremden Version neu, bleibt die Auswahl (auch
  Mehrfachauswahl) erhalten, solange es die Elemente noch gibt (gespeicherte Kennung, sonst Pfad bzw. eindeutiger Text).
  Während Text im Board getippt wird, wird nicht neu geladen; der fremde Stand kommt nach dem Tippen.

