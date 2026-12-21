# Alraune

<img src="build/brand/konrad-icon-dark.png" width="96" alt="Alraune">

(früher „Leitstand“; intern und im Repo-Namen heißt es teils weiter so, der Datenordner heißt seit dem 21.12.2026 „Alraune“ – siehe docs/MARKEN.md)

Desktop-App für macOS, Windows und Linux: ein Koordinator führt deine Projekte, verteilt Arbeit auf Threads und führt jeden Thread mit der
passenden Harness (Claude Code, Codex, Gemini CLI, OpenCode) aus – jeder Thread im eigenen Git-Worktree, lokal,
in Docker oder per SSH auf einem anderen Rechner.

> **English:** Alraune is a desktop app for macOS, Windows and Linux that orchestrates coding agents. A coordinator plans your projects and runs each
> thread with the right harness (Claude Code, Codex, Gemini CLI, OpenCode, Grok) in its own Git worktree, locally, in Docker or
> over SSH. The desktop app is Apache-2.0, the self-hostable sync server is AGPL-3.0. Docs are in German for now; issues and
> pull requests in English are welcome.

## Voraussetzungen

- macOS auf Apple Silicon, Windows 10/11 (x64) oder Linux (x64); zum Entwickeln ein aktuelles Node mit npm (entwickelt mit Node 26).
- Mindestens eine der CLIs installiert und angemeldet: `claude`, `codex`, `gemini`, `opencode` oder `grok` (Grok Build von xAI:
  `curl -fsSL https://x.ai/cli/install.sh | bash`, dann `grok login`; ohne Alraune-Werkzeuge und Connectors, siehe docs/ARCHITEKTUR.md).
  Alraune meldet nie selbst an; die Anmeldung bleibt bei der jeweiligen CLI („Verbinden“ → „Im Terminal anmelden …“ öffnet nur deren
  Login-Befehl im Terminal). Liegt eine CLI nicht im üblichen Pfad, lässt sie sich unter
  Einstellungen → Harnesses über „Verbinden“ → „Pfad zur CLI wählen“ verbinden.
- Optional: `gh` für Pull Requests, Docker für Container-Orte, Tailscale für den Gerätewechsel.

## Starten

Entwicklung:

```bash
npm install
npm run dev
```

Als App bauen (unsigniert, nur für den eigenen Rechner):

```bash
npm run dist:dir
```

Die App liegt danach unter `dist/mac-arm64/Alraune.app`. Weil sie nicht signiert ist, beim ersten Start per
Rechtsklick → Öffnen starten. `npm run dist:mac` baut zusätzlich ein DMG.

Daten liegen in `~/Library/Application Support/Alraune/data` (SQLite; früher `leitstand`, beim ersten Start der neuen Version kopiert, der alte Ordner bleibt als Sicherung). Eine zweite, getrennte Instanz, etwa zum
Testen oder für den Gerätewechsel auf einem Rechner:

```bash
LEITSTAND_DATA_DIR=/tmp/leitstand-b LEITSTAND_DEVICE_NAME=Testgerät npm run dev
```

## Bedienung

- **Erster Start:** Eine kurze Einrichtung in vier Schritten prüft die CLIs und legt das erste Projekt aus einem
  Ordner an.
- **Projekt-Chat:** Du beschreibst, was passieren soll; der Koordinator plant, legt Threads an und wählt je Thread
  Harness und Modell nach den Routing-Regeln. Er fragt über Karten nach, wenn er dich braucht.
- **Threads:** Jeder Thread arbeitet in einem eigenen Worktree. Status, Fortschritt, Kosten und Zusammenfassung stehen
  auf der Karte; im Thread selbst gibt es Folge-Nachrichten, Stopp und Fortsetzen sowie ein Terminal im Worktree.
- **Änderungen prüfen:** Je Thread den Diff ansehen, dann übernehmen (Squash oder Merge, Konflikte werden vorher
  erkannt), verwerfen oder als Pull Request öffnen. Läuft ein Thread noch, sind diese Aktionen gesperrt.
- **Projekt-Werkzeuge:** Threads in ein anderes Projekt verschieben oder löschen (Chats in der Seitenleiste über „···“),
  Dateien als Kontext anheften, Speicherplatz der Worktrees ansehen und aufräumen.
- **Bibliothek:** Artefakte der Threads mit Vorschau, Suche, Filtern, Umbenennen, Versionen und Import. Kommentar-Pins auf
  Designs, HTML-Seiten, Markdown und PDF gehen gesammelt an den Chat. Herunterladen als HTML, ZIP, PDF, PNG (1× oder 2×),
  ein ganzes Projekt als ZIP über das Projektmenü.
- **Docs:** Markdown-Dokumente je Projekt mit Vorschau, Kommentaren und Versionen; ←/→ blättert zwischen den Docs.
- **Connectors und Rechte:** MCP-Server werden aus den CLI-Konfigurationen nur gelesen und je Projekt freigegeben;
  Werkzeug-, Website- und App-Rechte werden über Karten erteilt. Unter „Quellen“ kommen Plugins, Skills und Connectors aus
  Marktplätzen (auch privaten) dazu, mit Vorschau vor dem Hinzufügen; Connectors laufen über die Brücke der App, Geheimnisse
  stehen nie in Harness-Konfigurationen.
- **Arbeitsorte:** Projekte können lokal, in einem Docker-Container oder per SSH auf einem anderen Rechner laufen. Reste
  abgebrochener Läufe räumt das Prüfen eines Orts weg; Container gelöschter Projekte lassen sich nach Rückfrage entfernen.
- **Browser für Tests:** Threads testen Web-Apps nur über Alraunes eigene Browser-Werkzeuge, nie im eigenen Google Chrome
  (Claude Code läuft in Threads mit `--no-chrome`). Wahlweise im eingebauten Browser oder in „Chrome mit Alraune-Profil“
  (Chrome for Testing mit eigenem Profil, lädt sich bei Bedarf selbst). Jeder Thread bekommt dort einen Tab in der
  Gruppe „Alraune“, ohne den Fokus zu nehmen; „Eigenes Fenster je Thread“ ist einstellbar.
- **Chrome-Erweiterung:** Einstellungen → Browser für Tests → Chrome-Erweiterung → „Verbindung einrichten“, dann den
  angezeigten Ordner in `chrome://extensions` als entpackte Erweiterung laden. Das Popup zeigt, welcher Agent gerade im
  Browser arbeitet, mit Stopp-Knopf; die Seitenleiste zeigt Schritte und Zusammenfassung. Läuft in Chrome, Edge, Brave,
  Vivaldi, Arc und Chromium; Einzelheiten in `docs/ERWEITERUNG-VERTEILEN.md`.
- **Datenumzug:** Beim ersten Start wird `~/Library/Application Support/leitstand` nach `…/Alraune` kopiert und
  geprüft; der alte Ordner bleibt mit `ALRAUNE-UMZUG.txt` als Sicherung. Danach die Chrome-Erweiterung einmal entfernen
  und aus dem neuen Ordner laden (die Einstellungen warnen, solange die alte Kopie läuft).
- **Inkognito-Chat:** Geist oben rechts auf der Startseite. Der Chat lebt nur im Arbeitsspeicher: keine Einträge in der
  Datenbank oder Seitenleiste, kein Abgleich, kein Gerätewechsel, kein Projektgedächtnis, keine Routing-Einträge. Die
  Harness läuft lesend (keine Schreibwerkzeuge, keine Befehle, keine Connectors, Skills oder Hooks) in einem eigenen leeren
  Ordner; Anhänge sind aus. Beim Verlassen (neuer Chat, „Neu“, Startseite verlassen, Fenster oder App schließen) löscht
  Alraune die Sitzungsdateien, die die CLI angelegt hat, und den Ordner; nach einem Absturz beim nächsten Start (Liste
  offener IDs in `incognito-pending.json`, ohne Inhalte). Wählbar: Claude Code und Codex. Gemini CLI lädt im lesenden Modus noch
  MCP-Server und Hooks aus der eigenen Konfiguration, bei Grok ist das nicht geprüft, OpenCode hält den Verlauf in einer
  Datenbank – diese drei folgen später. Grenzen: Codex führt zusätzlich eigene SQLite-Verzeichnisse
  (`~/.codex/state_5.sqlite` u. a.), die Alraune nicht anfasst; Claude Code legt in `~/.claude.json` einen Eintrag mit
  Ordnerpfad und Einstellungen an (keine Inhalte). Bei den Anbietern gelten deren eigene Regeln zur Speicherung.
- **Ohne Netz:** Die Seitenleiste sagt es und was weiter geht; Fehler von Läufen nennen die fehlende Verbindung zuerst.
- **Kürzel:** ⌘K Suchen und Befehle, ⌘N neuer Thread (im Projekt), ⇧⌘N neues Projekt, ⌘1–⌘9 angepinnte Projekte,
  ⌘\ Seitenleiste, ⌘. rechtes Panel, ⌘, Einstellungen, ⌘/ alle Kürzel.

## Prüfen

```bash
npm run typecheck
npm test
npm run build
```

## Stand der Verschlüsselung: nicht extern geprüft

Teilen und Abgleichen sind Ende-zu-Ende verschlüsselt (libsodium: XChaCha20-Poly1305, X25519, Ed25519, Argon2id für
Link-Passwörter). Der Sync-Server sieht Chiffrat, Größen, Zeitpunkte und wer mit wem teilt – keine Inhalte, Projekt- oder
Thread-Namen. Aufbau, Bedrohungsmodell und alle bekannten Grenzen stehen in `docs/KRYPTO.md`.

Ehrlich dazu:

- **Niemand außerhalb des Projekts hat das Protokoll oder den Code geprüft.** Es gibt keinen Audit, keine formale
  Analyse und keine Prüfung durch Kryptografen. Geprüft ist nur, was die eigenen Tests abdecken: Testvektoren, Rundläufe,
  Manipulationen (vertauschte, gekürzte, veränderte Einträge), ein bösartiger Server in Ende-zu-Ende-Tests, Rechte am
  Server gegen SQLite und Postgres, dazu interne Sicherheits-Reviews mit den Befunden in `docs/KRYPTO.md`.
- **Verwendet werden nur fertige Bausteine** (libsodium über `libsodium-wrappers-sumo`, `shamir-secret-sharing`) – keine
  eigene Kryptografie. Das Zusammenspiel (Schlüsselverteilung, Rotation, Notfall-Zugang, Signaturen der Autoren) ist
  aber eigener Code und damit die wahrscheinlichste Fehlerquelle.
- **Für vertrauliche Daten** gilt: erst einsetzen, wenn eine externe Prüfung vorliegt, oder nur mit einem selbst
  betriebenen Server und Personen, denen man vertraut. Sicherheitscodes vergleichen, bevor man teilt.
- Die App ist unsigniert; ob eine heruntergeladene Fassung echt ist, lässt sich nicht über eine Signatur prüfen.

Fund einer Lücke: bitte nicht öffentlich als Issue, sondern vertraulich melden, siehe [`SECURITY.md`](SECURITY.md).

## Bekannte Grenzen

- **Unsigniert:** keine Signatur, keine Notarisierung, kein Auto-Update (vorbereitet in `docs/PAKETIERUNG.md`,
  braucht ein Apple-Developer-Konto).
- **Windows und Linux** (x64) werden mitgebaut, sind aber weniger geprüft als macOS: unsigniert (Windows SmartScreen warnt
  beim ersten Start), ohne Diktat und App-Steuerung, Kürzel mit Strg statt ⌘. Details in `docs/PAKETIERUNG.md`.
- **SSH-Orte:** MCP-Tunnel und Live-Ausgabe über SSH sind nicht mit einer echten Harness geprüft; Pull Requests über SSH
  sind bewusst aus.
- **Nach einem Neustart** stehen laufende Threads auf „Gestoppt“ und lassen sich fortsetzen; der Hinweis darauf fehlt
  bei eingeklappter Seitenleiste.
- **Verschobene Threads:** Die Karte im Quell-Chat zeigt danach noch „wird vorbereitet“.
- **„Im Terminal anmelden …“** nutzt immer die CLI aus dem Standardpfad, nicht einen selbst gewählten CLI-Pfad.
- **Hilfs-Commits** beim Übernehmen werden nicht GPG-signiert.
- **Gelöschte Projekte** lassen ihre Worktrees liegen.
- Cloud-Sitzungen und eine Handy-Ansicht sind nicht gebaut; der Sync-Dienst ist selbst zu betreiben (`server/README.md`).

Was echt, nur per Test oder gar nicht geprüft ist: `docs/GEPRUEFT.md`.

Architektur und Regeln: `docs/ARCHITEKTUR.md`. Plan: `docs/plan.txt`. Design-Entwurf: `docs/design/`.

## Selbst betreiben oder Alraune Cloud

Teilen, Abgleich und Organisationen laufen über den Sync-Server unter `server/`. Du kannst ihn kostenlos selbst betreiben
(Anleitung in `server/README.md`) oder den gehosteten Dienst Alraune Cloud nutzen, der das Projekt finanziert. Beides nutzt
denselben offenen Code; die Abo-Stufen und Grenzen greifen nur im gehosteten Betrieb.

## Mitmachen

Issues und Pull Requests sind willkommen. Wie es geht, steht in [`CONTRIBUTING.md`](CONTRIBUTING.md): Commits mit
`git commit -s` abzeichnen, für Änderungen am Server zusätzlich dem [CLA](CLA.md) zustimmen. Es gilt der
[Verhaltenskodex](CODE_OF_CONDUCT.md).

## Lizenz

| Teil | Lizenz |
|---|---|
| Desktop-App, `packages/protocol`, `mobile/`, Doku | [Apache 2.0](LICENSE) |
| Sync-Server `server/` | [AGPL 3.0](server/LICENSE) |

Hinweise zu mitgelieferter Fremdsoftware: [`NOTICE`](NOTICE) und die erzeugten `THIRD_PARTY_NOTICES.md`
(`node scripts/third-party-notices.cjs`). Die Lizenzen gelten für den Code, nicht für Name und Zeichen: siehe
[`TRADEMARKS.md`](TRADEMARKS.md). Alraune ist ein unabhängiges Projekt und gehört zu keinem der angebundenen Anbieter.
