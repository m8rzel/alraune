# Alraune

<img src="build/brand/konrad-icon-dark.png" width="96" alt="Alraune">

(früher „Leitstand“; intern, im Repo-Namen und in Datenordnern heißt es weiter so – siehe docs/MARKEN.md)

Native macOS-App: ein Koordinator führt deine Projekte, verteilt Arbeit auf Threads und führt jeden Thread mit der
passenden Harness (Claude Code, Codex, Gemini CLI, OpenCode) aus – jeder Thread im eigenen Git-Worktree, lokal,
in Docker oder per SSH auf einem anderen Rechner.

## Voraussetzungen

- macOS auf Apple Silicon, ein aktuelles Node mit npm (entwickelt mit Node 26).
- Mindestens eine der CLIs installiert und angemeldet: `claude`, `codex`, `gemini`, `opencode` oder `grok` (Grok Build von xAI:
  `curl -fsSL https://x.ai/cli/install.sh | bash`, dann `grok login`; ohne Alraune-Werkzeuge und Connectors, siehe docs/ARCHITEKTUR.md).
  Alraune meldet nie selbst an; die Anmeldung bleibt bei der jeweiligen CLI („Verbinden“ → „Im Terminal anmelden …“ öffnet nur deren
  Login-Befehl im Terminal). Liegt eine CLI nicht im üblichen Pfad, lässt sie sich unter
  auf der Seite Harnesses & Abos über „Verbinden“ → „Pfad zur CLI wählen“ verbinden.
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

Daten liegen in `~/Library/Application Support/leitstand/data` (SQLite; der Ordnername bleibt nach der Umbenennung). Eine zweite, getrennte Instanz, etwa zum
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
- **Projekt-Werkzeuge:** Threads in ein anderes Projekt verschieben, Dateien als Kontext anheften, Speicherplatz der
  Worktrees ansehen und aufräumen.
- **Bibliothek:** Artefakte der Threads mit Vorschau, Suche, Filtern, Umbenennen, Export und Import.
- **Connectors und Rechte:** MCP-Server werden aus den CLI-Konfigurationen nur gelesen und je Projekt freigegeben;
  Werkzeug-, Website- und App-Rechte werden über Karten erteilt.
- **Arbeitsorte:** Projekte können lokal, in einem Docker-Container oder per SSH auf einem anderen Rechner laufen.
- **Kürzel:** ⌘K Suchen und Befehle, ⌘N neuer Thread (im Projekt), ⇧⌘N neues Projekt, ⌘1–⌘9 angepinnte Projekte,
  ⌘\ Seitenleiste, ⌘. rechtes Panel, ⌘, Einstellungen, ⌘/ alle Kürzel.

## Prüfen

```bash
npm run typecheck
npm test
npm run build
```

## Bekannte Grenzen

- **Unsigniert:** keine Signatur, keine Notarisierung, kein Auto-Update (vorbereitet in `docs/PAKETIERUNG.md`,
  braucht ein Apple-Developer-Konto).
- **Nur macOS, nur Apple Silicon** gebaut und geprüft.
- **SSH-Orte:** Diff und Übernehmen gibt es dort noch nicht; ob eine Harness am Ziel verfügbar ist, wird nur lokal
  erkannt. MCP-Tunnel und Live-Ausgabe über SSH sind nicht mit einer echten Harness geprüft.
- **Lange Threads:** Nachrichtenlisten sind nicht virtualisiert; bei sehr vielen Nachrichten wächst der Speicher der
  Oberfläche (gemessen bis etwa 450 MB nach einer Stunde Dauerlast, nach einem Projektwechsel wieder deutlich weniger).
- **Nach einem Neustart** stehen laufende Threads auf „Gestoppt“ und lassen sich fortsetzen; einen eigenen Hinweis
  darauf gibt es noch nicht.
- **Verschobene Threads:** Die Karte im Quell-Chat zeigt danach noch „wird vorbereitet“.
- **„Im Terminal anmelden …“** nutzt immer die CLI aus dem Standardpfad, nicht einen selbst gewählten CLI-Pfad.
- **Hilfs-Commits** beim Übernehmen werden nicht GPG-signiert.
- **Gelöschte Projekte** lassen ihre Worktrees liegen.
- Cloud-Sitzungen, eine Handy-Ansicht und ein Sync-Dienst sind nicht gebaut.

Architektur und Regeln: `docs/ARCHITEKTUR.md`. Plan: `docs/plan.txt`. Design-Entwurf: `docs/design/`.
