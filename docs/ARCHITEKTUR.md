# Alraune – Architektur und Regeln für parallele Arbeit

(Die App hieß bis Dezember 2026 „Leitstand“; Code, Repo und interne Kennungen heißen weiter so – siehe docs/MARKEN.md.)

Native macOS-App (Electron 45 + electron-vite 6 + React 19 + Tailwind 4 + TypeScript 7).
Daten in SQLite (better-sqlite3) im Hauptprozess. Plan: `docs/plan.txt`. Design: `docs/design/*.dc.html`
(HTML-Mockups, die Inline-Styles sind die Wahrheit für Farben, Abstände, Schriftgrößen).

## Ordner

```
src/shared/types.ts        Domänentypen (Project, Thread, Message, Decision, RoutingRule, Device, UiEvent …)
src/shared/ipc.ts          IPC-Vertrag LeitstandApi: Kanalname → Signatur. Oberfläche ruft window.leitstand.invoke(kanal, …)
src/shared/api/*.ts        Kanäle und Typen je Funktionsbereich (phase2, browser, locations, hub), in LeitstandApi eingemischt
src/preload/               Brücke (invoke, onEvent, onPty)
src/main/index.ts          App-Start, Fenster, registriert IPC-Module
src/main/context.ts        initContext/getCtx/getRepo (ohne Electron, testbar)
src/main/db/               schema.ts (Grund-Migrationen), migrations/*.ts (Migrationen je Bereich), repo.ts (Repo-Klasse, synchron)
src/main/bus.ts            emitUi(UiEvent) → alle Fenster; internal EventEmitter
src/main/services/         decisions.ts (anlegen/beantworten/warten), memory.ts (speichern, buildProjectContext, syncRoutingDoc),
                           startup.ts + starters.ts (Hintergrunddienste registrieren)
src/main/ipc/              handle.ts (typisierter ipcMain.handle), core.ts (app, projects, memory, decisions, artifacts)
src/main/harness/          types.ts (HarnessAdapter, HarnessEvent, WorkLocation) + Adapter je CLI, login.ts (Login-Befehle, Neuprüfen)
src/main/threads/          manager.ts (Vertrag: startThread/sendToThread/stopThread/resumeThread), Worktrees, PTY, ipc.ts,
                           inbox.ts („Ohne Projekt“: verstecktes Projekt prj_inbox, je Chat ein Ordner <Daten>/scratch/<threadId>,
                           kein Koordinator, nie Verschiebe-Ziel, nicht in projects.list)
src/main/mcp/              endpoint.ts (Vertrag: getMcpEndpoint, Werkzeugnamen), Server
src/main/routing/          service.ts (Vertrag: resolveRouting/recordRoutingDecision/recordHarnessSwitch), Router
src/main/coordinator/      Koordinator (Agent SDK), ipc.ts (chat.*, routing.*)
src/main/handoff/          service.ts (Vertrag), Gerätewechsel per Tailscale, ipc.ts (devices.*, handoff.*)
src/main/permissions/      Rechte je Projekt (rules.ts Abgleich, store.ts, harness-args.ts Abbildung auf die CLIs), ipc.ts (Phase 2)
src/main/quota/            Kontingente aus Stream-Events und CLI-Dateien (nur lesend), Ollama-Erkennung
src/main/browser/          eingebautes Browser-Fenster, MCP-Werkzeuge browser_*, Website-Rechte, Aktivitätskarten
src/main/accessibility/    App-Steuerung per Bedienungshilfen (MCP app_*, Rechte-Karte je App, Swift-Helfer mit JXA-Rückfall;
                           fordert die Berechtigung nie selbst an; Alraune selbst, Terminals und Sicherheits-Apps gesperrt)
src/main/locations/        Arbeitsorte Docker und SSH (Erkennung, Ordner, Container, entfernter Start mit MCP-Tunnel);
                           das Prüfskript räumt alte Laufordner (STALE_RUN_SWEEP), verwaiste Container nur nach Rückfrage
src/main/net/online.ts     Netzstatus nur vom Betriebssystem (net.isOnline) für Meldungen; blockiert nie etwas
src/main/dictation/        Diktat über nativen Swift-Helfer (native/dictation, Spracherkennung nur auf dem Gerät),
                           ein Prozess zugleich, endet bei Stopp, Fenster zu/Neuladen, App-Ende oder nach 10 min
src/main/github/           GitHub über die gh-CLI des Nutzers: Status, Repos (nur lesend), Klonen als Projekt, Repo als Remote
                           eintragen (origin bzw. „github“ neben fremdem origin, mit Prüfung der gemeinsamen Geschichte); nie anmelden, nie pushen
src/main/hub/              Bibliothek (Artefakt-Versionen, Kommentare), Docs, geplante Aufgaben, Connectors
                           (Import aus CLI-Konfigs nur lesend, OAuth mit PKCE/Loopback, Werkzeug-Rechte je Connector,
                           Bereich je Connector: alle Projekte mit Abschalten je Projekt oder nur ausgewählte, inkl. „Ohne Projekt“),
                           connector-bridge.ts/-proxy.ts (stdio/SSE hinter einem HTTP-Endpunkt, Benachrichtigungen per SSE
                           und GET-Rückkanal), download.ts (Export je Artefakt und Projekt-ZIP), design-pdf.ts (PDF, capturePng)
src/renderer/              Oberfläche
tests/                     vitest (läuft unter Electron-Node: `npm test`)
```

## Regeln

- Sprache: UI-Texte, Kommentare, Logs **Deutsch**. Bezeichner (Dateien, Variablen, Funktionen, Typen) **Englisch**.
- **Kein git commit, kein push.** Kein `npm install` (Abhängigkeiten sind installiert; wenn wirklich etwas fehlt: im Bericht nennen).
  Nichts global installieren, keine Logins bei CLIs durchführen, keine Tailscale-Einstellungen ändern.
- Nur die eigenen Dateien anfassen. Gemeinsame Dateien (`src/shared/*`, `src/main/db/*`, `src/main/services/*`,
  `src/main/index.ts`) **nur additiv** und **nur mit dem Edit-Werkzeug** (nie ganze Datei neu schreiben) – andere arbeiten gleichzeitig darin.
  Schema-Änderungen eines Bereichs als **neuer Eintrag am Ende** seiner Datei `src/main/db/migrations/<bereich>.ts`
  (`{ name, sql }`, Name eindeutig und dauerhaft; gemerkt in der Tabelle `applied_migrations`). `schema.ts` nicht mehr erweitern.
- **Neue Tabellen und der Gerätewechsel:** jede Tabelle muss in `handoff/types.ts` entweder exportiert werden oder in der
  Ausschlussliste mit Begründung stehen – ein Test schlägt sonst fehl. Kann ein älteres Ziel den neuen Stand nicht mehr
  vollständig speichern, `HANDOFF_PROTOCOL` erhöhen: die Quelle bricht dann vor dem Anhalten ab („hat eine ältere Version“), und das Ziel lehnt
  Angebote mit unbekannten Tabellen/Feldern ab (`schemaGaps`), statt sie still zu verwerfen. Vor dem Empfang prüft das Ziel
  den freien Platz (Zwischenlager + Einspielen + 256 MB Reserve; `LEITSTAND_HANDOFF_FREE_BYTES` simuliert eine volle Platte).
- Vertragsdateien (`threads/manager.ts`, `routing/service.ts`, `handoff/service.ts`, `mcp/endpoint.ts`): Signaturen stabil halten,
  nur der Besitzer füllt die Rümpfe.
- Hintergrunddienst starten: in eigener Datei `registerStarter('name', fn)` aus `services/startup.ts` aufrufen und in
  `services/starters.ts` eine `import './…'`-Zeile ergänzen (Edit, additiv).
- **Claude-Freigaben (Entscheidung Marcel, 2026-12-16):** `permissions.allow` aus `~/.claude/settings.json` und aus
  `.claude/settings.json`/`settings.local.json` des Projekts gelten in Alraune-Threads bewusst weiter (dort erlaubte
  Befehle laufen ohne Alraune-Karte), damit Hooks, Plugins und Skills aktiv bleiben. Kein `--setting-sources` setzen;
  die Rechte-Übersicht nennt die Lücke unter „nicht durchgesetzt“.
- Live-Updates an die Oberfläche nur über `emitUi(...)` mit den `UiEvent`-Typen; die Oberfläche lädt dann per IPC nach.
  Ausnahme: Zustände eines einzelnen Fensters (`window.fullscreen`, `nav.step` aus Wischgeste/Maustasten) schickt
  `createWindow` in `src/main/index.ts` nur an dieses Fenster.
- Geheimnisse nie in Logs. Zugangsdaten von Connectors nur verschlüsselt (safeStorage) in der DB, an Harnesses nur über
  0600-Dateien oder ausgefilterte Umgebungsvariablen, nie in Argumenten (Prozessliste).
  Grenze (live geprüft): Prozesse desselben Nutzers lesen die Start-Umgebung eines Prozesses per `ps -E` und jede
  0600-Datei – auch die Shell-Befehle der Harness selbst. Das gilt für das Server-Passwort von `opencode serve` (nur per
  Umgebung möglich; ein Plugin entfernt es nur aus der vererbten Umgebung) und die `{file:}`-Geheimnisse; beides steht
  in der Rechte-Übersicht unter „nicht durchgesetzt“.
- Prüfen: `npm run typecheck` (zeigt ggf. auch Fehler anderer, die gerade arbeiten – nur eigene beheben), `npm test`,
  `npx electron-vite build`.
- Zweite, getrennte App-Instanz: `LEITSTAND_DATA_DIR=/tmp/x LEITSTAND_DEVICE_NAME=Test npm run dev`.
- Test-Instanz, die nicht stört: zusätzlich `LEITSTAND_TEST=1` → Fenstertitel „Alraune Test“, Fenster ohne Aktivierung
  (`showInactive`), unter macOS kein Dock-Symbol (`accessory`), keine System-Mitteilungen, Browser-Fenster nicht nach vorn.
  In Playwright die Fenstergröße per `setContentSize` setzen, nicht per `setViewportSize` (sonst bleibt unten ein unbemalter Streifen).
- Prüfhilfe Umbenennung: `LEITSTAND_PRINT_PATHS=1 Alraune.app/Contents/MacOS/Alraune` gibt internen Namen, `userData` und
  Datenordner aus und beendet sich sofort, ohne etwas zu öffnen (gepackt: `leitstand` unter Application Support, Electron-Name
  `leitstand` – der Schlüsselbund-Eintrag „leitstand Safe Storage“ hängt daran).

## Interne Events

Hauptprozess-intern über `internal` aus `src/main/bus.ts` (EventEmitter, nicht an die Oberfläche).

| Event | Sender | Empfänger | Payload |
|---|---|---|---|
| `thread.finished` | Thread-Manager, wenn ein Lauf endet (Status `review`, `done`, `failed`, `stopped`, `needs_you` durch Rückfrage) | Koordinator: Ergebnis geht beim nächsten Koordinator-Zug als Hinweis in den Kontext | `{ projectId, threadId, status, summary? }` – `summary` = letzte Antwort der Harness (gekürzt ist ok) |

Senden: `internal.emit('thread.finished', { projectId, threadId, status, summary })`.

## Prüfen und Übernehmen (src/main/review/)

- `git.ts`: git nur per `execFile` mit Argument-Liste. `diff.ts`: Thread-Arbeitsordner wird aus der DB bestimmt und geprüft
  (Worktree unter `<dataDir>/worktrees/<projectId>/<threadId>`, gleiches Repo, Branch `leitstand/*`); Basis ist
  `merge-base(HEAD Projektordner, Thread-Branch)`; Uncommittetes über einen temporären Index, der echte bleibt unberührt.
- `merge.ts`: Vorschau per `merge-tree --write-tree` ohne den Projektordner anzufassen; Übernehmen per `commit-tree` +
  `merge --ff-only` (Squash oder Merge), nie force, nie push; gesperrt bei laufendem Thread, Konflikt, Änderungen oder
  ungetrackten Dateien im Projektordner, losgelöstem HEAD. Offene Worktree-Änderungen werden vorher als Commit auf dem
  Thread-Branch festgehalten (`--no-verify`, ohne Hooks). Ein Lauf, der auf eine Karte wartet, zählt als laufend. Verwerfen: Terminal schließen, Worktree nur entfernen, wenn git ihn als
  Neben-Worktree kennt, nur den eigenen `leitstand/*`-Branch löschen.
- `gh.ts`: PR nur bei `gh auth status` ok und GitHub-Remote, nur auf Klick; pusht nur `refs/heads/<leitstand-branch>`
  (pre-push-Hooks des Repos laufen bewusst; Zeitlimit 5 Min.).
  Alraune meldet nie selbst bei gh an.
- `costs.ts`: nur gemeldete Token/Kosten aus `thread.run`-Ereignissen, sonst „unbekannt“.
- Ereignisse in `events` (und als Statuszeile im Projekt-Chat): `thread.merged`, `thread.discarded`, `thread.pr`.
- SSH-Projekte: dieselben Schritte laufen am Ziel über `remote-git.ts` (`GitHost`: lokal `execFile`, am Ziel
  `runRemoteScript` aus `locations/remote.ts`, alle Argumente gequotet). Thread-Worktree am Ziel ist nur
  `<repo>.leitstand-worktrees/<threadId>` mit gleichem common-dir und eigenem Branch, nie der Projektordner.
  PR über SSH ist aus (`gh.ts` meldet `unsupported`, `createPr` bricht bei `wd.remote` ab). Docker: deaktiviert.

## Harness-Status am Ziel und Hinweis nach Neustart

- `locations/remote-harness.ts`: bei „Prüfen“ eines SSH-Orts nur lesend `--version` und Login-Status der CLIs am Ziel
  (Codex: `login status` plus `auth_mode`/`last_refresh` aus `auth.json`, nie Tokens; älter als 30 Tage gilt als
  „vermutlich abgelaufen“). Gespeichert in `location_checks`; Routing (`routing/availability.ts`) und Harness-Wahl im
  Thread meiden am Ziel nicht nutzbare Harnesses. Ohne Prüfung bleibt alles wählbar.
- `threads/interrupted.ts`: beim Beenden merkt `rememberRunningAtQuit` laufende Threads, beim Start sammelt
  `collectInterruptedAtStartup` sie (plus Absturz-Reste) als Hinweis in der Seitenleiste; fortgesetzte, einzeln
  angesehene oder für den Gerätewechsel angehaltene Threads fallen heraus.
- Lange Listen (Thread-Verlauf, Projekt-Chat) laufen über `components/VirtualList.tsx` (`@tanstack/react-virtual`);
  Zustand, der das Aushängen überleben muss (aufgeklappte Werkzeuggruppen, Freitext in Karten), liegt außerhalb der Zeile.

## Grok-Adapter (src/main/harness/grok.ts)

Quelle: offizielle Doku von Grok Build (docs.grok.com/build/cli/headless-scripting; github.com/xai-org/grok-build,
`crates/codegen/xai-grok-pager/docs/user-guide/` 02, 05, 07, 14, 22; Apache-2.0). Argumente gegen `grok --help`
1.0.100 abgeglichen (auch das nicht gelistete `--no-auto-update` wird angenommen); ein echter Lauf steht aus (kostet
Kontingent), sonst gegen eine Fake-CLI geprüft (tests/harness-grok.test.ts).

- Aufruf: `grok --single=<auftrag> --output-format streaming-json --cwd <pfad> --no-auto-update` (plus
  `GROK_DISABLE_AUTOUPDATER=1`), `-m`, `--reasoning-effort`, Kontext als `--rules=…`. Neue Läufe bekommen eine eigene
  `--session-id` (UUID), damit die Sitzung auch nach einem Abbruch fortsetzbar ist; Folgeläufe `--resume <id>`.
- Ereignisse: `text` (Stücke), `tool_call`/`tool_call_update` (Dateiänderungen aus `locations` bei kind edit/delete/move),
  `plan` → Checkliste, `end` → Ergebnis mit Kosten/Token, `error`. Unbekannte Typen werden ignoriert.
- Rechte: headless kann Grok nicht nachfragen → `--permission-mode dontAsk`, Schreiben im Arbeitsordner und in erlaubten
  Ordnern per `--allow Edit/Write(…/**)`, ausführungsrelevante Dateien per `--deny`, sichere Muster als
  `--allow "Bash(<präfix> *)"`, „immer fragen“ und „abgelehnt“ als `--deny`. Kein `--trust`: Projekt-Konfiguration
  (`.grok/config.toml` mit MCP-Servern, Hooks) wird so nicht ungefragt aktiv.
- Annahmen: (1) Login-Erkennung = `$GROK_HOME/auth.json` existiert oder `XAI_API_KEY` gesetzt (kein Status-Befehl;
  Inhalt wird nie gelesen). (2) Limit-Format ist nicht dokumentiert: Fehlertexte mit rate limit/quota/429 gelten als Limit.
  (3) `dontAsk` und die Edit/Write-Muster wie dokumentiert.
- MCP: Das Leitstand-MCP kommt als Plugin nur für diesen Prozess: `--plugin-dir <tmp>/leitstand-grok-*/leitstand` mit
  `.claude-plugin/plugin.json` und `.mcp.json` (http, Bearer-Header; Ordner 0700, Datei 0600, nach dem Lauf gelöscht).
  `--plugin-dir` ist laut CLI-Hilfe „always trusted“ (MCP startet ohne Rückfrage); dass Grok das Format erkennt, zeigt
  `grok inspect` (1.0.100). Werkzeugnamen in Grok: `leitstand__<werkzeug>`, freigegeben per `--allow MCPTool(leitstand__*)`.
  Nur lokal: `planRemoteRun` überträgt nur einzelne Dateien ans SSH/Docker-Ziel, keinen Plugin-Ordner – dort hat Grok
  (noch) keine Leitstand-Werkzeuge. Grok kennt kein eigenes MCP-Timeout wie Claude Code (`MCP_TOOL_TIMEOUT`); ob eine lange
  offene Entscheidung abbricht, zeigt erst ein echter Lauf. Connectors bindet der Adapter weiterhin nicht an;
  Connector-Import liest `~/.grok/config.toml` nur lesend. Eigene MCP-Server des Nutzers: siehe unten.
- Orte: SSH ja (Status am Ziel nur lesend: Version, Existenz von auth.json); Docker ohne eingehängten Login.

## Eigene MCP-Server des Nutzers in Harness-Läufen

Grundsatz: In normalen Läufen (Threads) kommt Alraunes Server-Injektion (Leitstand-MCP, Connectors) **dazu**; die
MCP-Server, die der Nutzer in seiner CLI selbst eingerichtet hat, bleiben aktiv. Kein fremdes `HOME`/`XDG_*`/`*_HOME`,
keine ersetzte Konfigurationsdatei, kein `--strict-mcp-config`/`--no-mcp`. Nur der Koordinator bekommt ausschließlich
die eigenen Server (Claude `--strict-mcp-config`, Codex `codexUserMcpOffArgs`, Gemini `--allowed-mcp-server-names`,
OpenCode über `OPENCODE_COORDINATOR_PERMISSION`, Grok über `dontAsk` ohne Freigabe).

| Harness | Wie Alraune injiziert | Warum die Nutzer-Server bleiben |
|---|---|---|
| Claude Code | `--mcp-config <tmp>` (ohne `--strict-mcp-config`) | Claude führt `--mcp-config` mit `~/.claude.json`/`.mcp.json` zusammen |
| Codex | `-c mcp_servers.<name>.…` | Überschreibt nur diese Schlüssel, `config.toml` bleibt |
| Gemini CLI | eigene System-Einstellungsdatei per `GEMINI_CLI_SYSTEM_SETTINGS_PATH` | `mcpServers` ist `shallow_merge` über System-Vorgaben < Nutzer < Workspace < System (Bundle 0.74.1 gelesen). Bis Dezember 2026 setzte der Adapter zusätzlich `--allowed-mcp-server-names <nur unsere>` – das blendete Nutzer- und Erweiterungs-Server aus und überging `mcp.excluded`. Jetzt: keine Erlaubnisliste; ganz gesperrte Connectors/Server (`mcp__<name>` abgelehnt) kommen nach `mcp.excluded`. Die bisherige System-Einstellungsdatei wird in unsere übernommen (unsere Server gehen bei gleichem Namen vor), `GEMINI_CLI_SYSTEM_DEFAULTS_PATH` zeigt weiter auf die alte `system-defaults.json` |
| OpenCode | `OPENCODE_CONFIG_CONTENT` | Wird als letzte Ebene über global (`$XDG_CONFIG_HOME/opencode`), `OPENCODE_CONFIG` und Projekt gemischt (Binary 1.19.6 gelesen); Alraune setzt nur eigene `mcp`-Schlüssel |
| Grok Build | `--plugin-dir <tmp>/…/leitstand` | `~/.grok/config.toml` (`GROK_HOME`) bleibt; Plugin kommt dazu. Im Modus `dontAsk` laufen Werkzeuge eigener Server nur mit „immer erlauben“ in den Projekt-Rechten (wird `--allow MCPTool(<server>__…)`) oder einer Freigabe in der eigenen Grok-Konfiguration. Projekt-`.grok/config.toml` bleibt ohne `--trust` aus |

Einstellungen → Harnesses zeigt je Harness die eigenen MCP-Server (Name, Art stdio/http/sse, Fundort im Tooltip,
abgeschaltete durchgestrichen) über `harness.userMcp` → `listHarnessUserMcp` (`hub/connector-import.ts`, dieselben
Leser wie der Connector-Import). Befehle, URLs, Kopfzeilen und Umgebung verlassen den Hauptprozess nicht; kaputte Dateien
erscheinen als „Konfiguration nicht lesbar: <pfad>: Syntaxfehler in Zeile …“ ohne Inhalt. Nicht angezeigt: Gemini-
Erweiterungen und Gemini-System-Einstellungen (laufen aber mit).

Trockenlauf: `scripts/fake-harness/{gemini,opencode,grok}` bilden die Ladereihenfolge der echten CLIs nach
(`mcp-view.cjs`) und antworten mit den Servern, die die CLI mit genau diesen Argumenten, dieser Umgebung und diesen
Dateien laden würde; `FAKE_HARNESS_DUMP_DIR` legt den Bericht als JSON ab. `tests/harness-user-mcp.test.ts` fährt die
echten Adapter damit gegen ein Test-HOME.

## Artefakte unabhängig von Harness und Konto

Artefakte gehören dem Projekt in Alraune (`<dataDir>/artifacts/<projekt>/<artefakt>/v<n>/`, Tabellen `artifacts` +
`hub_artifact_*`), nicht einer Harness oder einem Anbieter-Konto. Versionen sind unveränderlich: neue Inhalte und
Wiederherstellen legen eine neue Version an – außer der Inhalt gleicht dem aktuellen Stand (dann nichts). Ansehen legt nie
etwas an. Jede Version trägt ihren Urheber (`author`: „Du“, Harness-Name oder „Koordinator“); ein älteres Ziel ohne diese
Spalte lehnt das Bündel beim Gerätewechsel über `schemaGaps` ab (bewusst ohne neue Protokollversion). Der Gerätewechsel nimmt Dateien und Tabellen mit (handoff/bundle.ts).

- **Werkzeuge für alle Harnesses** (Leitstand-MCP, auch für den Koordinator): `artifact_publish` (neu), `artifact_list`,
  `artifact_read` (HTML bzw. Markdown-Quelle, 1 MB), `artifact_update` (neue Version), `artifact_export` (Datei in
  `<Projektordner>/Exporte/`: html, zip, pdf, png, md, original – dieselben Formate wie „Herunterladen“, src/main/hub/download.ts). Scope: nur Artefakte des eigenen Projekts.
- **Whiteboards** sind Designs ohne Boards im Modus `whiteboard`: alle Inhalte sind native Elemente im Manifest (Notizen mit
  Farbe aus `NOTE_COLORS`, Texte, Formen, Bereiche `frame`, Verbinder `connector` mit `from`/`to`). Werkzeuge
  `whiteboard_create`/`whiteboard_read`/`whiteboard_edit`; Anordnung und Prüfung rein in `src/shared/whiteboard*.ts`
  (auch die statische SVG-Übersicht als index.html). Ein HTML-Entwurf lässt sich in der Oberfläche umwandeln
  (`lib/htmlToWhiteboard.ts`, neue Version). Boards mit Skript oder Bedienelementen sind beim Abspielen klickbar (`scripted`, nur Ansicht).
- **Ohne Leitstand-Werkzeuge** (z. B. Grok an Docker-Orten; Thread-Regeln dann ohne MCP): Harness legt Dateien direkt unter
  `.leitstand/artifacts/` im Arbeitsordner ab; der Thread zeigt „Als Artefakt übernehmen“ (gleiche Datei → neue Version,
  Herkunft in `hub_artifact_meta.origin_url = workdir:<thread>/<pfad>`; Symlinks nie, auch nicht als Ordner). Am SSH-Ziel
  listet `hub/workdir-remote.ts` die Ablage per Skript (Größe, Zeit, SHA-1; gleiche Symlink-Regeln) und holt eine Datei erst
  beim Übernehmen (base64, max. 20 MB). `.leitstand/` steht in `info/exclude` des Repos (lokal wie am SSH-Ziel, unversioniert;
  gesetzt bei jedem Thread-Start in einem Git-Repo), wird also nicht mitcommittet.
- **Ansicht:** Versionen (Ansehen, Vergleichen nebeneinander, Wiederherstellen), Kommentare (gehen mit id und Werkzeug-Hinweis
  an den Thread bzw. Koordinator), „Weiterbearbeiten“ mit frei wählbarer Harness (neuer Thread mit Auftrag, der auf
  `artifact_read`/`artifact_update` verweist). Import aus ChatGPT/Gemini/v0/Datei/Link bleibt manuell.

## Abmachungen Koordinator / Routing / MCP

- **Streaming im Projekt-Chat:** `message.delta` trägt in `text` nur das **neue Stück** (anhängen). `messageId` ist eine vorläufige
  Stream-ID (`stm_…`), keine Nachrichten-ID. Die fertige Nachricht kommt danach als `message.created` (role `coordinator`)
  mit `meta.streamId` = derselben Stream-ID; die Oberfläche ersetzt dann die vorläufige Blase.
- **Routing-Entscheidung speichern:** `startThread({ routing })` speichert sie per `recordRoutingDecision` (Thread-Manager).
  Der Koordinator prüft danach `latestRoutingDecision` und speichert nur, wenn noch keine da ist.
- **Karten im Projekt-Chat** (`role: 'coordinator'`): `thread_card` (meta `threadId`, `harness`, `reason`),
  `routing_card` (meta `ruleId` + `variant: 'saved'` = „Routing gemerkt“ mit Rückgängig = `routing.deleteRule`;
  `variant: 'weakened'` = erkannte Regel zu oft überstimmt; meta `suggestionId` + `variant: 'suggestion'` = Vorschlag mit
  `routing.acceptSuggestion` / `routing.rejectSuggestion`), `decision_card` (meta `decisionId`, auch im Thread bei
  `decision_request` eines Threads), `artifact` (meta `artifactId`, bei Threads zusätzlich `threadId`, `threadTitle`).
  Nachrichten von Threads an den Koordinator: role `thread`, kind `text`, meta `threadId`, `threadTitle`.
- **Harness-Verfügbarkeit für den Router:** `routing/availability.ts` liest `listHarnesses()` aus `harness/registry.ts`
  (oder einen per `setHarnessInfoProvider` gesetzten Anbieter). Limits: `markHarnessLimited(harness, resetsAt?)`.
- **MCP-Server:** `getMcpEndpoint({ projectId, threadId })` liefert `http://127.0.0.1:<port>/mcp?project=…&thread=…` und das
  Bearer-Token. Rechte-Abfrage: `--permission-prompt-tool mcp__leitstand__permission_request`; Antwort ist Text-JSON
  `{"behavior":"allow","updatedInput":…}` bzw. `{"behavior":"deny","message":…}`. Lange Werkzeugaufrufe (Entscheidungen)
  blockieren, bis du antwortest – für Claude Code ggf. `MCP_TOOL_TIMEOUT` hoch setzen.

## Kommentar-Pins auf Markdown und PDF (src/renderer/src/components/hub/DocPins.tsx)

- Markdown-Pins hängen an einem Block (`block:N`, Index über h1–h6, p, li, pre, blockquote, td, th, img), PDF-Pins an einer
  Seite (`page:N`, Lage in pt von oben links). `library.ts` prüft beide Anker; ältere Versionen zeigen weiter die alte Vorschau.
- PDFs rendert `pdfjs-dist` (devDependency, wird gebündelt). Seiten zeichnen erst in Sichtnähe und geben die Leinwand fern
  wieder frei. CMaps, Standardschriften, wasm und ICC-Profile kopiert das Vite-Plugin `pdfjsAssets()` in
  `electron.vite.config.ts` nach `out/renderer/pdfjs/`; die Daten kommen über `hub.artifacts.pdfData` (nur .pdf, ≤ 64 MB).

## Offene Aufräumpunkte

- `src/renderer/src/components/phase2/ModelEffortPicker.tsx` ist seit f0f38e9 unbenutzt (ersetzt durch `components/composer/HarnessPicker.tsx`). Löschung offen, wartet auf Marcels Ja.
- `src/renderer/src/components/hub/PageComments.tsx` (`PageWithPins`) ist seit f8e2583 unbenutzt: alte HTML-Entwürfe öffnen
  in der Bearbeitungsfläche (`DesignViewer` mit `asDraft`). Löschung offen, wartet auf Marcels Ja.

## Bibliothek gegen den Entwurf (docs/design/Library.dc.html)

- Übernommen: Titel, Suche (Titel und Inhalt, mit Hervorhebung), Reiter Neueste/Artefakte/Chats/Geplante Aufgaben/Importiert
  (nur mit Inhalt, „Neueste“ immer), „Typ ⌄“, „Neu ⌄“, Quellen-Chips (echte Quellen mit Logo), Kacheln mit Vorschau.
- „Etwas Neues erstellen“: nur echte Funktionen (Doc aus Vorlage, HTML/Datei importieren, Link speichern, Geplante Aufgabe).
  (Stand damals; heute legen die Kacheln Folien, Tabelle, Design, Daten und Whiteboard über einen Auftrag an die Harness an.)
- Zusätzlich: Projekt-Filter, Sortierung, Raster/Liste. Vorschaubilder unter `<dataDir>/thumbs` (wandern beim Gerätewechsel
  nicht mit, werden neu erzeugt). HTML-Vorschau per iframe mit `sandbox=""` (keine Skripte).

## Projekt-Werkzeuge (src/main/projects/, IPC in src/shared/api/project-tools.ts)

- **Projekteinstellungen** (`components/project/ProjectSettingsDialog.tsx`): ein Dialog mit Navigation links (Allgemein,
  Benachrichtigungen, Gedächtnis, Routing | Umgebung, Werkzeuge, Nutzung | Erweitert); alle Projekt-Einstellungen liegen
  dort, der Kontext-Tab verweist nur noch darauf (tests/project-settings.test.ts prüft die Erreichbarkeit).
- **Mitteilungen je Projekt** (`notify-prefs.ts`, `projects.notify.get`/`projects.notify.set`): Schalter für „braucht dich“,
  fertig, fehlgeschlagen, Erinnerungen; Setting `notify.projects`, nur Abweichungen gespeichert, ausgewertet in
  `threads/notify.ts`. Bleibt auf dem Gerät (wandert beim Gerätewechsel nicht mit); beim Löschen eines Projekts bleibt der
  Eintrag liegen (harmlos, ohne Projekt wird nichts gemeldet).

- **Thread verschieben** (`move-thread.ts`, `threads.moveTargets`/`threads.move`): nur wenn kein Lauf aktiv ist, der Status
  nicht running/queued ist und keine Karte offen ist; beide Projekte lokal und nicht auf einem anderen Gerät; Ziel ist ein Git-Repo.
  Drei Fälle: ohne eigenen Worktree → umhängen, im Ziel sofort ein neuer eigener Worktree (nie der Projektordner); **gleiches Repo** → `git worktree move` (bei DB-Fehler zurück)
  nach `worktrees/<ziel>/<thread>`, Branch und uncommittete Änderungen bleiben; **anderes Repo** → nur ohne uncommittete
  Änderungen und ohne eigene Commits gegenüber HEAD des Quellprojekts, der alte Worktree bleibt liegen (im Speicher als verwaist
  aufräumbar), sonst Abbruch mit Meldung. Mit dem Thread wandern messages/decisions/routing_decisions/events (Kosten)/artifacts
  (Dateien bleiben im Artefaktordner des Quellprojekts, Pfad bleibt gültig; der Gerätewechsel nimmt sie als `artifact-file` mit).
  Harness-Sitzungen werden gelöscht (anderer Arbeitsordner) – der nächste Lauf bekommt den Verlauf als Zusammenfassung.
  Projekt-Chat-Karten (thread_id NULL) bleiben im Quellprojekt; Statuszeile `thread.moved` in beiden Chats.
- **Angeheftete Dateien** (`pins.ts`, Tabelle `project_pins`, wandert beim Gerätewechsel mit): Pfad relativ zum Projektordner,
  geprüft per realpath (kein Symlink-Ausbruch, nicht `.git`). `buildProjectContext` nennt die Pfade (keine Inhalte) als Abschnitt
  „Angeheftete Dateien“ – damit sehen Koordinator und Threads sie.
- **Speicher** (`storage.ts`, `projects.storage`): Größen per `du -sk` (eigener Prozess). Worktrees, Artefakte, Vorschaubilder,
  Verlauf (Textmenge von messages/events in der DB). Aufräumen (`projects.cleanWorktrees`) nur nach Rückfrage, nur Ordner unter
  `worktrees/<projectId>/`, die kein Thread nutzt, die git als Neben-Worktree kennt, mit `leitstand/*`-Branch und ohne
  uncommittete/ungetrackte Dateien; `git worktree remove` ohne `--force`, Branch bleibt.
- **Harness verbinden** (`harness/binaries.ts`): eigener CLI-Pfad je Harness (Einstellung `harness.binaryPaths`, nur dieses Gerät),
  von `findBinary` bevorzugt. „Im Terminal anmelden“ öffnet nur Terminal.app und legt den Login-Befehl in die Zwischenablage.
