# Was wirklich geprüft ist

Stand: 19. Dezember 2026 (Build `dist/neu39`; Teilen-, Cloud- und Speicher-Abschnitte auf dem Stand der Cloud-Runde). Drei Stufen, damit niemand eine Testzeile für einen echten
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
| Rechte je Artefakt | Bob „Nur lesen“ am Doc, „Nur kommentieren“ am Design, Speichern abgelehnt | Server lehnt gesperrte und markenlose Kennungen ab (403), gefälschte Marke wird verworfen | – |
| Kommentare abgleichen | Pin von Alice bei Bob mit E-Mail, Bob („Nur kommentieren“) antwortet per Klick, Antwort bei Alice; Doc-Kommentar bei Bob | Ende-zu-Ende gegen echten Server: Autor, Erledigt, Bearbeiten/Löschen, „Nur lesen“ → 403, Fälschungen verworfen; „Nur Speicher“ | Alices Pin, Doc-Kommentar und Bobs Rechte per Aufruf angelegt, nicht geklickt; Ändern/Löschen und Doc-Antworten nicht im Fenster geklickt; Rolle „Kommentieren“ im ganzen Projekt nur im Server-Test |

## Alraune Cloud (lokal)

Echt heißt hier: das Compose-Cloud-Profil (Sync-Server gehostet, Postgres, MinIO, Mailpit, Caddy mit lokalem TLS) auf
diesem Rechner, drei App-Testinstanzen und Chromium per Playwright, Mails aus Mailpit. Nichts davon ist online.

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Neukunde | Cloud in der App gewählt, Code aus Mailpit, Schlüssel, Stufe Free | – | echte Domain, echter Mailversand |
| Bezahlen | Free → Pro jährlich über die Attrappe (Rechnung 60 €), Team mit 3 Plätzen → 4 Plätze, Kündigung zum Periodenende | Schonfrist, Nur-Lesen über der Grenze, Webhook-Signatur und Doppel, Stripe gegen lokalen Nachbau | Stripe selbst (nie gelaufen) |
| Zweites Gerät, Teilen, Organisation | per Klick in drei App-Instanzen, Fotos angesehen: Cloud einrichten (Code aus Mailpit getippt, Wortprüfung); Kopplung über beide Oberflächen (Text einfügen, gleicher Code, „Code stimmt überein“ + „freigeben“) → Projekt auf dem Laptop, Geräteliste aktualisiert sich; Teilen-Dialog an Bob (Sicherheitscode, Rolle Bearbeiten) → Bob vergleicht unter „Mit mir geteilt“ denselben Code und öffnet das Projekt; Bob bucht Team über die Abo-Seite (Attrappe „Bezahlen“ in Chromium), gründet „Werkstatt Bob“, Einladen mit 1 Platz abgelehnt mit Hinweis auf Plätze, 3 Plätze über die Abo-Seite (Preis-Vorschau), Einladung per Mail, Dora nimmt in der App an (Code schon verglichen → Schlüssel sofort); als Mitglied Verschieben gesperrt mit Hinweis, nach Rolle „Verwalten“ verschiebt Dora ein Projekt über den Teilen-Dialog in die Organisation | – | Projekt anlegen selbst per IPC (Ordner-Dialog); Kopieren-Knopf nicht geklickt (Zwischenablage), Text eingefügt |
| Konto-Seiten im Web | Übergabe aus der App, Rechnungen, Export als ZIP, Löschen-Seite mit Hindernissen; Passkey mit virtuellem Authenticator | Magic Link einmalig, Cookie-Reichweite, CSRF, Passkey-Fälschungen, Löschen trifft nur das eigene Konto | echter Passkey (Touch ID, Telefon) |
| Konto löschen mit Karenzzeit | Seite per Playwright gegen lokalen Server (Vormerken, Ansicht „vorgemerkt“, Zurücknehmen, 375 px ohne waagrechtes Scrollen), 403-Meldung der App per Anfrage; alle drei Mails (vorgemerkt, zurückgenommen, gelöscht) über SMTP in Mailpit angekommen und gelesen | Sperre für App/Live/Cookie-Routen, Zurücknehmen, Ablauf mit gesteuerter Uhr löscht nur fällige Konten samt Blobs, Hindernisse, 0 Tage = sofort (SQLite und Postgres); App: Meldung, Live 4403, gedrosselter Abgleich, Wiederaufnahme | Hinweis in den App-Einstellungen nicht in der gepackten App angesehen; Mailversand über einen echten Anbieter |
| Versionsverträglichkeit, Grenzen | – | zu alte App 426, zu alter Server, Rate-Limits, Dateigröße je Stufe, /healthz, /readyz | – |

Die ausführliche Fassung mit Commit je Punkt führt die Projektseite im Vault; diese Datei ist der Auszug fürs Repo.

## Nur Speicher (ohne Server)

Echt heißt hier: App-Testinstanzen (Testmodus, Ersatz-Harness, eigene Datenordner) per Playwright geklickt und auf
Bildschirmfotos angesehen – über lokale Ordner, einen lokalen MinIO-Container (S3) und für den Umzug einen lokalen
Sync-Server. Inhalte (Nachricht, Doc, Design) teils per App-Aufruf statt per Tastatur angelegt; Einrichten, Koppeln,
Wörter, S3-Formular, Umzug und Leeren sind geklickt.

| Bereich | Echt | Nur Test | Offen |
|---|---|---|---|
| Einrichten Ordner | Nur Speicher → Ordner wählen (Testinstanz ohne Dialog) → Schlüssel → Wortprüfung → Projekt an; Ordner auch als getippter Pfad | – | echter Ordner-Dialog |
| Kopplung | B: „Mit einem anderen Gerät koppeln“, Text bei A eingefügt, gleicher Code auf beiden, freigegeben → Projekt bei B | falsche Wörter, veränderter Text | – |
| Drei Geräte | C mit den 24 Wörtern (vertauschte Wörter abgelehnt: „passen nicht zusammen“), Doc-Zeile von C kommt bei A und B an; Geräteliste mit drei Einträgen | – | – |
| Abgleich hin und zurück | Nachricht, Doc-Zeile, Design mit Bild (hero.png, gleiche Prüfsumme) von A nach B; Doc-Zeile, Nachricht, Board-Umbenennung von B nach A | gleichzeitige Änderungen über drei Engines, Anhang 300 KB | – |
| Lange offline | B beendet, auf A 110 Änderungen in 110 Durchgängen (Snapshot bei 100 geschrieben, Segmente bleiben, weil B/C noch nicht gelesen haben), B startet und hat alles | Verdichten mit Aufräumen, neues Gerät liest nur noch Snapshot + Rest | Aufräumen und „nur Snapshot“ nicht in der App gesehen (C war beendet, hielt die Segmente fest – so gewollt) |
| Konfliktkopie, halbe Datei | Dropbox-Kopie („… (Konfliktkopie …)“) im eigenen Ordner und „ 2“-Kopie im fremden Ordner: App heil, Kopien im jeweils eigenen Ordner entfernt; halb geschriebenes Segment: nichts übernommen, kein Fehler, nach Vervollständigen übernommen; verändertes Segment: Hinweis „Daten im Speicher sind verändert oder beschädigt“ in den Einstellungen, nach Reparatur weg | iCloud-Platzhalter, Manipulation, Rücksetzung | Hinweis bei halb geschriebenen Daten erst nach 15 min (nicht abgewartet) |
| S3 | Formular in der App gegen MinIO-Container: falscher Schlüssel → klare Meldung (SignatureDoesNotMatch), richtiger → Schlüssel, Kopplung B, Nachricht und Design mit Bild hin, Nachricht zurück | dieselben Szenarien gegen MinIO (Ende-zu-Ende-Test mit `ALRAUNE_TEST_S3`) | AWS S3, R2, Backblaze, Hetzner |
| Umzug Speicher ↔ Speicher | A und B: Ordner → Nur lokal → S3 (Formular), Projekt schaltet sich am neuen Ort ein, B neu gekoppelt, Doc-Zeile von B kommt an; „Alten Speicher leeren“ mit Rückfrage → alter Ordner leer | Speicher → lokal → neuer Ordner | direkter Wechsel ohne „Nur lokal“ nicht angeboten (Hinweis in der App) |
| Umzug Server ↔ Speicher | S3 → Eigener Server (lokal, Code aus dem Server-Log) → Projekt dort an, Hinweis bietet Leeren des alten Buckets; Server → Nur lokal → Ordner (Pfad getippt) → Projekt an, „Am alten Ort bleibt alles“ | – | Leeren eines alten Servers nicht angeboten (so gewollt); am neuen Ort gibt es neue 24 Wörter |
| iCloud Drive, Dropbox | – | – | **nicht geprüft**: Verhalten echter Clients (Platzhalter, Konfliktkopien, Verzögerung) nur nachgestellt |
| WebDAV | – | – | bewusst nicht gebaut: Auflisten braucht PROPFIND mit XML-Antworten, ob ein PUT atomar ersetzt, hängt vom Server ab (die Speicherschnittstelle verlangt es), dazu Formular, Typen, Zugangsdaten und ein weiterer Container – kein kleiner Schritt. Eingebundenes WebDAV-Laufwerk (Finder, Nextcloud-Client) geht als Ordner, ungeprüft |

Funde aus diesen Läufen, repariert und mit Test (Mutationsprobe: Test schlägt ohne Fix fehl):

- Neues Gerät verlor Nachrichten, wenn es das Log eines Geräts vor dem Log las, das das Projekt mitbringt (C las B vor
  A): Einträge ohne Projekt wurden verworfen, der Lesestand lief weiter. Jetzt geparkt und nachgeholt; in der App mit
  „noch nicht angekommenem“ Ordner von A nachgestellt, C hat danach alle Nachrichten.
- Ein Gerät, das einen fremden Speicher nur gewählt hatte (Schlüssel fehlte), bekam nach „Nur lokal“ **Alten Speicher
  leeren** angeboten und hätte die Daten der anderen Geräte gelöscht. Jetzt nur noch für einen Speicher, in dem das Gerät
  eingetragen war; in der App gegengeprüft.
- Mehrere Geräte mit gleichem Rechnernamen waren in Geräteliste und Hinweisen nicht zu unterscheiden; jetzt mit dem Ende
  der Kennung.
