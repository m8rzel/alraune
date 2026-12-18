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
| Eigener Server | Ein selbst betriebener Sync-Server (Docker, `server/`). Ohne Grenzen, alle Funktionen. |
| Gehostete Cloud | Dieselbe Technik als Abo-Dienst. Noch nicht verfügbar; der Knopf ist sichtbar, aber gesperrt. |

Zurück auf **Nur lokal** trennt die Verbindung und vergisst Konto, Schlüssel und Abgleich-Stand auf diesem Gerät.
Projekte, Chats und Nachrichten bleiben vollständig erhalten.

## Ablauf für eine Person (Phase 1)

1. Server-Adresse eintragen, **Verbinden**.
2. E-Mail-Adresse, Anmeldecode aus der Mail (beim eigenen Server ohne Mailversand steht er im Server-Log).
3. **Schlüssel erzeugen**: 24 Wörter. Aufschreiben oder als PDF sichern, dann drei davon zur Kontrolle eingeben.
   Danach liegen die Wörter nirgends mehr – weder in der App noch auf dem Server.
4. Projekte einzeln einschalten. Mit geht: Projekt, Chats, Nachrichten, Docs, Designs, Whiteboards und Dateien, die ausdrücklich an eine eigene
   Nachricht gehängt wurden (verschlüsselt, bis 30 MB je Datei). Nie dabei: Dateien aus den Ordnern, Logins,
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
- Die Reihenfolge stützt sich auf die Uhr des hochladenden Geräts. Zeitpunkte mehr als 5 Minuten in der Zukunft
  zählen als „jetzt“, eine leicht falsch gehende Uhr kann aber trotzdem den Ausschlag geben.
- Der Laufstatus eines Threads bleibt auf dem Gerät, auf dem er läuft.
- Bei jedem Abgleich wird jeder Datensatz eines Projekts geprüft; bei sehr großen Projekten kostet das spürbar Zeit.

## Bezahlmodell (Phase 3)

Begrenzt wird nur beim gehosteten Dienst, nie im Code: Selbst betrieben gibt es alles. Stufen Free, Pro, Team, Enterprise;
Preise stehen in der Konfiguration des Dienstes. Zahlungsanbieter hinter einer Schnittstelle, getestet nur gegen eine Attrappe.

## Lizenzen

App und Protokoll-Paket: Apache 2.0 (`LICENSE`, `packages/protocol/LICENSE`). Server: AGPL 3.0 (`server/LICENSE`).

## Phasen

| Phase | Inhalt | Stand |
|---|---|---|
| 1 | Schlüssel, Abgleich für eine Person, Server im Docker, Speicherort-Einstellung | gebaut |
| 2 | Teilen mit Personen und per Link (Schlüssel nach `#`), Sicherheitscode | gebaut |
| 3 | Gehostete Stufen, Abo-Seite, Zahlungsattrappe (Stripe nur hinter Schnittstelle, ohne Konto) | gebaut |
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

Offen: Rechte Kommentieren/Weiterbearbeiten an einzelnen Artefakten, Bilder in Designs mitnehmen. Links: Bilder und
Anhänge gehen nicht mit (nur Texte); „In Alraune öffnen“ wirkt erst mit installierter, gepackter App (ohne sie
passiert beim Klick nichts – dann Adresse kopieren); übernommene Threads tragen keine Harness-Sitzung mit.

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

- Einladung vor dem Annehmen: Der Name der Organisation ist verschlossen; die Zeile heißt „Einladung von …“ und sagt,
  dass der Name nach dem Annehmen erscheint. Nach dem Annehmen erklärt „Noch kein Zugriff“, mit wem der
  Sicherheitscode zu vergleichen ist.
- „Code stimmt“ beim Admin gibt wartenden Mitgliedern die Schlüssel sofort (vorher erst bei der nächsten Wartung,
  bis zu einer Minute).
- Teilen-Dialog eines Organisations-Projekts: Mitglieder der Organisation sind dort nur sichtbar (verwaltet unter
  Einstellungen → Organisation); die Notfall-Identität erscheint nicht als Person.
- Übernommene Links mit schon vorhandenem Projektnamen heißen „… (Kopie)“.

