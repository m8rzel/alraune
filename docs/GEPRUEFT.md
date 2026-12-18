# Was wirklich geprüft ist

Stand: 18. Dezember 2026 (Build `dist/neu31`, Commit 143f75d). Drei Stufen, damit niemand eine Testzeile für einen echten
Lauf hält:

- **Echt** – selbst laufen sehen: in der gepackten App oder in einer Testinstanz (eigener Datenordner, `LEITSTAND_TEST=1`)
  per Klick bzw. Playwright, oder gegen ein echtes Ziel (CLI, Container, Rechner, Netzdienst).
- **Nur Test** – durch automatische Tests (`npm test`, vitest unter Electron-Node) abgedeckt, aber nicht in der App
  durchgeklickt oder nicht gegen das echte Gegenüber gelaufen.
- **Offen** – weder noch: angenommen oder bewusst nicht gebaut.

Grundlage jeder Stufe: Typecheck ohne Fehler, 743 Tests grün (16 übersprungen – die Live-Tests, die ein echtes Ziel per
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

Die ausführliche Fassung mit Commit je Punkt führt die Projektseite im Vault; diese Datei ist der Auszug fürs Repo.
