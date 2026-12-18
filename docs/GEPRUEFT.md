# Was wirklich geprüft ist

Stand: 18. Dezember 2026 (Build `dist/neu38`; Teilen-, Cloud- und Speicher-Abschnitte auf dem Stand der Cloud-Runde). Drei Stufen, damit niemand eine Testzeile für einen echten
Lauf hält:

- **Echt** – selbst laufen sehen: in der gepackten App oder in einer Testinstanz (eigener Datenordner, `LEITSTAND_TEST=1`)
  per Klick bzw. Playwright, oder gegen ein echtes Ziel (CLI, Container, Rechner, Netzdienst).
- **Nur Test** – durch automatische Tests (`npm test`, vitest unter Electron-Node) abgedeckt, aber nicht in der App
  durchgeklickt oder nicht gegen das echte Gegenüber gelaufen.
- **Offen** – weder noch: angenommen oder bewusst nicht gebaut.

Grundlage jeder Stufe: Typecheck ohne Fehler, App- und Server-Tests (SQLite und Postgres) grün (die übersprungenen sind – die Live-Tests, die ein echtes Ziel per
Umgebungsvariable brauchen), `electron-vite build` sauber, Prüfung des ersten Starts der gepackten App.

## Harnesses

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Claude Code | Läufe mit haiku: Thread, Folge-Nachricht, Stopp/Fortsetzen, MCP-Werkzeuge, Connector über die Brücke (Codewort aus stdio-Server im Worktree) | Parser für alle Stream-Ereignisse, Limit, Wiederholung, Offline-Meldung | Fortschritt und Rückkanal (GET) der Brücke mit echter Harness |
| Codex | Läufe mit gpt-5.6-luna (Aufwand niedrig), auch im Docker-Container | Parser, Sandbox-Abbildung der Rechte | – |
| Gemini CLI, OpenCode | – | Adapter, Parser, Rechte-Abbildung | echter Lauf (Logins fehlen, macht Marcel) |
| Grok | ein Lauf mit den App-Werkzeugen, legte ein Artefakt per MCP an | Adapter, `--plugin-dir` | `artifact_update`, Plugins nativ über `--plugin-dir`, Connectors |
| Koordinator | drei parallele Threads über den Koordinator in der gepackten App, Stopp/Fortsetzen, Neustart mitten im Lauf | Werkzeuge, Routing-Regeln | Gemini, OpenCode und Grok als Koordinator, automatischer Wechsel bei Limit |

## Arbeitsorte

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Docker | Container anlegen ohne Pull, Prüfen, Fake-CLI-Lauf mit Stopp, Terminal; Aufräumen alter Laufordner (busybox-Image); fremder Container wird nicht entfernt; verwaiste Container erscheinen mit Rückfrage | – | der Klick „Entfernen“ selbst in der Oberfläche; Container beim Projekt-Löschen automatisch entfernen |
| SSH | Prüfen, Ordner anlegen, Fake-CLI-Lauf gegen den Mac mini; Tab „Änderungen“: Diff und Übernehmen am Ziel (Mac mini) | Boot-Skript, Signale | MCP-Tunnel (`ssh -R`) und Live-Ausgabe mit echter Harness; „Als Artefakt übernehmen“ am Ziel per Klick; PR über SSH ist bewusst aus |
| Gerätewechsel (Tailscale) | MacBook ↔ Mac mini hin und zurück, nur Unterschiede beim zweiten Mal, Abbruch mitten im Wechsel | was seitdem dazukam: Skills, Plugins, Connector-Definitionen ohne Zugangsdaten, Chats ohne Projekt, Protokoll v5 | Koordinator-Zug nach selbst gestartetem Wechsel |

## Bibliothek, Docs, Designs

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Kommentar-Pins | Design-Boards, einfache HTML-Seiten, Markdown (Pin wandert mit dem Textblock), PDF mit pdf.js (3 Seiten, JPX-Bild, nicht eingebettete Schrift) | Anker-Prüfung (`page:N`, `block:N`), Text an die Harness | sehr große PDFs (100+ Seiten), JBIG2-/CJK-PDFs |
| Herunterladen | HTML, ZIP, PDF, PNG 1× (1280 px) und 2× (2560 px), Design-Board 2×, ganzes Projekt als ZIP über das Projektmenü | fehlende Dateien landen unter „Fehlt“ in der README, Namenskollisionen | PNG 2× auf einem Nicht-Retina-Bildschirm (evtl. hochskaliert); Projekte nahe 200 MB |
| Docs | Editor, Vorschau, Kommentare, ←/→ blättert zwischen Docs | – | ⌘W/⌘Q-Speichern; ←/→ nimmt der Vorschau das waagrechte Scrollen |
| Versionen, Artefakte im Verlauf | Anzeigen, Vergleichen, Miniaturen | – | echter Lauf „zeig mir eine Alternative“ |

## Erweiterungen

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Marktplätze und Quellen | offizieller Marktplatz über https (316 Plugins), `anthropics/skills` (Skill übernommen) | privater Marktplatz über ein lokales Git-Repo, npm-, Archiv- und Befehls-Quellen, „Zugriff verweigert“ | echtes privates GitHub-Repo, SSH-Marktplatz, Hintergrundtakt, npm-Paket über die App |
| Connectors | stdio und HTTP in Claude-Threads; OAuth (Discovery, DCR, PKCE, Refresh) gegen einen eigenen Test-Anbieter mit Claude- und Codex-Thread; Herkunft geprüft/ungeprüft in der Liste | Registry-Abgleich, Herkunftszeile für Registry und Import, Brücke: Fortschritt nur an den anfragenden Aufruf, Liste-geändert über GET | echter OAuth-Anbieter mit vertraulichem Client, Docker-Katalog-Connectors, OAuth für SSE, Sampling über die Brücke |
| Skills, Plugins, Pillen | Skills in Claude-Threads, Plugin-Pillen über „/“ einsetzen | Rechte je Stufe | Senden mit einer Plugin-Pille an eine echte Harness; Befehle aus Plugins für andere Harnesses |

## Rund um die App

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Erster Start, alle Ansichten | leerer Datenordner, Einrichtung, erstes Projekt, alle Menüs und Dialoge hell und dunkel (gepackte App) | – | – |
| Offline | Seitenleisten-Hinweis an und aus (Netz in der Testinstanz abgeschaltet) | Fehler lokaler/Docker-Läufe beginnen mit „Keine Internetverbindung“ | echtes WLAN aus, VPN, Captive Portal; automatisch erneut senden ist nicht gebaut |
| Diktat | Oberfläche mit eingespielten Daten | Prozess-Grenzen | echtes Mikrofon, Sprechpausen mit echter Stimme |
| Signatur, Notarisierung, Auto-Update | – | – | braucht ein Apple-Developer-Konto |

## Teilen und Abgleichen (Phase 1)

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Sync-Server | Docker-Image als Nicht-root, gesund, Anmeldung per curl, Start gegen Postgres; Bündel ohne Repo | 14 Server-Tests je SQLite und Postgres (Rechte, Feed, Kopplung, Grenzen, WebSocket) | TLS hinter Reverse-Proxy, echter Mailversand, mehrere Instanzen |
| Einstellungsseite | Testinstanz: Nur lokal → eigener Server → Code → 24 Wörter → Kontrolle → Projekt eingeschaltet → Neustart weiter verbunden; hell, dunkel, schmal | – | gehostete Cloud (gesperrt), PDF-Druck nicht angesehen |
| Abgleich zweier Geräte | – | drei Testgeräte über echten Serverprozess: Kopplung, Wiederherstellen mit Wörtern, beide Richtungen, keine Doppel, Server-DB ohne Klartext, Wörter nirgends gespeichert, zurück auf Nur lokal behält alles | zwei laufende App-Instanzen gegeneinander per Klick; Kopplung per QR mit Kamera |
| Kryptografie | – | Testvektoren, Hüllen, Kopplung, Sicherheitscode | **nicht extern geprüft** |

## Teilen mit Personen, Organisationen, Links

Echt heißt hier: zwei oder drei App-Testinstanzen (`LEITSTAND_TEST=1`, Ersatz-Harness, eigene Datenordner) gegen einen
eigenen Sync-Server, per Playwright geklickt und auf Bildschirmfotos angesehen.

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Organisation, Einladung, Sicherheitscode | anlegen, einladen, annehmen, Code vergleichen → Schlüssel nach ~0,5 s, Mitglied entfernen | Rechte, Rollen, Schlüsselwechsel nach Entfernen (Server-Tests je SQLite/Postgres) | Hinweis beim Entfernten, dass nicht mehr abgeglichen wird |
| Projekt in Organisation verschieben | verschoben, beim Mitglied sichtbar; Org-Mitglieder im Teilen-Dialog nur lesbar | private Fassungen beim Server gelöscht, nur bei ganz eigenem Verlauf | – |
| Notfall-Zugang | 3 Teile einrichten, mit 2 Teilen und mit 24 Wörtern wiederherstellen (Tipphilfe) | Identität vom Besitzer signiert, ersetzte widerrufen, Schlüssel nie überschrieben | – |
| Konto-Wiederherstellung (24 Wörter) | frische Instanz, „kein altes Gerät mehr“, Projekt kommt mit | – | – |
| Firmenkonto (OIDC) | gegen einen lokalen Test-OIDC-Dienst, Code eintippen | Abbruch auch beim Server, Ablauf, Neustart, Domainliste | echter Anbieter (Entra, Google, Okta) |
| Lese-Links | anlegen, Ablauf ändern, Web-Ansicht im Browser, „Aus Link übernehmen“, „In Alraune öffnen“ (Ereignis in der Testinstanz ausgelöst) | Ablauf 410, Passwort, Pfade gekürzt, übernommene Inhalte gelten als fremd | `alraune://` über das echte macOS-Paket |
| Angehängte Dateien | Fortschritt, Abbrechen, Wiederholen, Platzhalter, Kontingent-Fehler, Abo-Seite mit Speicher (gedrosselte Leitung) | verschlüsselt in Teilen, Prüfsumme, MinIO-Ende-zu-Ende (einmal echt gegen MinIO) | AWS S3 und andere S3-Anbieter |
| Gleichzeitiges Bearbeiten | Doc, Design, Whiteboard in zwei Instanzen; Anzeige „bearbeitet gerade“, Zusammenführen, Hinweis bei gleichem Element | Yjs-Modell, Verdichten, zwei Engines gegen echten Server | Auswahl im Board-Editor nach dem Zusammenführen geht verloren |
| Bilder aus Werkzeugen | lokaler Test-MCP-Server mit Ersatz-Harness, Bild im Verlauf | Formate Claude, Codex, OpenCode, Grok; Gemini liefert keine Bilder; Aufräumen beim Projekt-Löschen | echte Läufe der CLIs mit Bild-Werkzeugen |

| Design-Dateien beim gemeinsamen Bearbeiten | Bild und Logo aus Alices Design bei Bob sichtbar, Hinweis „bearbeitet gerade“ | Ende-zu-Ende über Server und über „Nur Speicher“, Server/Ordner sieht kein Klartext-Muster | ein offenes Board lädt ein eingetroffenes Bild erst beim nächsten Öffnen |
| Entferntes Mitglied | Hinweis „Nicht mehr geteilt“, „Als eigenes Projekt behalten“ | Entfernen über Bereichsliste und über 404, Wiederaufnahme | dunkle Darstellung des Hinweises |
| Board-Auswahl nach Neuladen | Bob fügt oben ein Element ein, Alices Absatz bleibt gewählt | Kennung, Pfad, Text; gelöschtes Element | Aufschub während des Tippens im Fenster |
| Lese-Links mit Docs und Designs | Web-Ansicht im Browser (Doc, Design, Board verkleinert, Bild eingebettet, 360 px) | Board-Skripte laufen nicht (Gegenprobe ohne sandbox läuft) | Auswahl im Teilen-Dialog der App nicht im Fenster gesehen |
| Rechte je Artefakt | Bob „Nur lesen“ am Doc, „Nur kommentieren“ am Design, Speichern abgelehnt | Server lehnt gesperrte und markenlose Kennungen ab (403), gefälschte Marke wird verworfen | Kommentare werden nicht abgeglichen |

## Alraune Cloud (lokal)

Echt heißt hier: das Compose-Cloud-Profil (Sync-Server gehostet, Postgres, MinIO, Mailpit, Caddy mit lokalem TLS) auf
diesem Rechner, drei App-Testinstanzen und Chromium per Playwright, Mails aus Mailpit. Nichts davon ist online.

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Neukunde | Cloud in der App gewählt, Code aus Mailpit, Schlüssel, Stufe Free | – | echte Domain, echter Mailversand |
| Bezahlen | Free → Pro jährlich über die Attrappe (Rechnung 60 €), Team mit 3 Plätzen → 4 Plätze, Kündigung zum Periodenende | Schonfrist, Nur-Lesen über der Grenze, Webhook-Signatur und Doppel, Stripe gegen lokalen Nachbau | Stripe selbst (nie gelaufen) |
| Zweites Gerät, Teilen, Organisation | in echten App-Instanzen, aber per IPC statt per Klick: Kopplung mit gleichem Code, Projekt auf dem Laptop; geteilt mit Bob; Bob gründet Organisation, Einladung per Mail kommt an, Dora nimmt an | – | die Dialoge dazu gegen die Cloud nicht durchgeklickt (gegen den eigenen Server schon, Abschnitt oben) |
| Konto-Seiten im Web | Übergabe aus der App, Rechnungen, Export als ZIP, Löschen-Seite mit Hindernissen; Passkey mit virtuellem Authenticator | Magic Link einmalig, Cookie-Reichweite, CSRF, Passkey-Fälschungen, Löschen trifft nur das eigene Konto | echter Passkey (Touch ID, Telefon) |
| Versionsverträglichkeit, Grenzen | – | zu alte App 426, zu alter Server, Rate-Limits, Dateigröße je Stufe, /healthz, /readyz | – |

Die ausführliche Fassung mit Commit je Punkt führt die Projektseite im Vault; diese Datei ist der Auszug fürs Repo.

## Nur Speicher (ohne Server)

Echt heißt hier: zwei App-Testinstanzen mit eigenem Datenordner über einen gemeinsamen lokalen Ordner, per Playwright
geklickt und auf Bildschirmfotos angesehen.

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Einrichten | Nur Speicher → Ordner wählen (Testinstanz ohne Dialog) → Schlüssel → Wortprüfung → Projekt an | – | echter Ordner-Dialog |
| Kopplung | Text von B bei A eingefügt, gleicher Code auf beiden, freigegeben → Projekt bei B | 24 Wörter, falsche Wörter abgelehnt | – |
| Abgleich | Umbenennen auf B kommt bei A an | gleichzeitige Nachrichten und Doc-Änderungen über drei Engines, Anhang 300 KB | – |
| Robustheit | – | halbe Datei, iCloud-Platzhalter, Konfliktkopie, Manipulation, Rücksetzung, lange offline + Verdichten | – |
| S3 | – | dieselben Szenarien gegen MinIO | AWS S3, R2, Backblaze |
| iCloud Drive, Dropbox | – | – | **nicht geprüft**: Verhalten echter Clients (Platzhalter, Konfliktkopien, Verzögerung) nur nachgestellt |
| Umzug | – | Speicher → lokal → neuer Ordner, Projekt wieder an, alten Speicher leeren | Server → Speicher |
| WebDAV | – | – | nicht gebaut |
