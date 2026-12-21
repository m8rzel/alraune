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
src/main/handoff/          service.ts (Vertrag), Gerätewechsel per Tailscale, ipc.ts (devices.*, handoff.*, remote.*),
                           remote.ts (Fernsteuerung durch die iPhone-App am Peer-Server)
src/main/permissions/      Rechte je Projekt (rules.ts Abgleich, store.ts, harness-args.ts Abbildung auf die CLIs), ipc.ts (Phase 2)
src/main/quota/            Kontingente aus Stream-Events und CLI-Dateien (nur lesend), Ollama-Erkennung
src/main/browser/          Browser-Werkzeuge browser_*: eingebautes Fenster (window.ts) oder Chrome über CDP (chrome-driver.ts),
                           verteilt von router.ts; Website-Rechte, Aktivitätskarten, Overlay zum Zuschauen (overlay.ts)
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
mobile/                    iPhone-App (Expo, expo-router), eigenes package.json, nicht im Desktop-Build;
                           Vertrag mobile/src/api/contract.ts, README dort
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
| `thread.finished` | Thread-Manager, wenn ein Lauf endet (Status `review`, `done`, `failed`, `stopped`, `needs_you` durch Rückfrage) | Koordinator: Ergebnis geht beim nächsten Koordinator-Zug als Hinweis in den Kontext; `coordinator/auto-reply.ts` bündelt `review`/`done`/`failed`/`needs_you` für die eigene Rückmeldung (`stopped` nicht; nur bei `origin: 'coordinator'`) | `{ projectId, threadId, status, summary?, origin? }` – `summary` = letzte Antwort der Harness (gekürzt ist ok); `origin` = wer den Lauf angestoßen hat (`threadRunOrigin`) |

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

## Nachrichten während eines Laufs (src/main/threads/manager.ts `sendToThread`)

Schreibt der Nutzer in einen laufenden Thread, wird die Nachricht so früh zugestellt, wie die Harness es sauber zulässt.
Jede Adapter-Klasse sagt es mit `midRunInput` (`src/main/harness/types.ts`); der Zustand steht an der Nutzer-Nachricht
in `meta.delivery` (`src/shared/delivery.ts`) und erscheint ruhig darunter (`components/DeliveryNote.tsx`):
„Kommt nach dem laufenden Schritt an“ / „Kommt nach dem Ende des Laufs an“ → „Zugestellt“, bei Stopp „Nicht zugestellt – Lauf gestoppt“.

| Harness | Weg | Wie | Stand |
|---|---|---|---|
| Claude Code | `stream` | Thread-Läufe immer mit `--input-format stream-json --replay-user-messages` (auch SSH/Docker: stdin bleibt nach der Boot-Präambel offen). Auftrag und Nachrichten sind stream-json-Zeilen mit eigener `uuid`; `run.inject()` schreibt eine weitere Zeile. Laut Agent-SDK-Doku liest Claude sie nach den laufenden Werkzeugaufrufen und beantwortet beides in einer Antwort; endet der Zug vorher, beginnt im selben Prozess ein neuer Zug. „Zugestellt“, sobald die CLI die Zeile zurückgibt (`isReplay`) oder das `result` sie in `user_message_uuids` nennt. Beim ersten `result` schließt der Adapter stdin: Geschriebenes arbeitet die CLI noch ab und endet; spätere Nachrichten gehen wie bisher mit `--resume` in einen neuen Lauf. Unbestätigte Zeilen stellt der Manager am Ende mit einem neuen Lauf zu; gab die CLI nie eine Rückmeldung (ältere Fassung) und endete sauber, gelten sie als gelesen. Kosten: `total_cost_usd` ist im Eingabestrom eine laufende Summe – ab dem zweiten Zug im selben Prozess wird nur der Zuwachs gemeldet. Rechte (`--permission-prompt-tool`), Sitzungs-ID, Stopp (SIGINT…) und Vorwärmen unverändert. Koordinator-Läufe unverändert (Text-Eingabe bzw. vorgewärmt mit einer Zeile). | nur Test (Ersatz-Harness), nicht live geprüft |
| OpenCode | `after_step` | Nach dem Werkzeugschritt, wenn kein Schritt mehr offen ist und die Sitzung bekannt ist: `POST /session/:id/abort` (offizieller Abbruch, fertige Werkzeug-Teile liegen bei OpenCode schon gespeichert), dann neuer Lauf mit der Sitzung und allen wartenden Nachrichten (in Reihenfolge, ein Auftrag). Restrisiko: startet das Modell genau zwischen Werkzeug-Ergebnis und Abbruch schon den nächsten Schritt, bricht der Abbruch diesen ab (Fenster von Millisekunden). `prompt_async` während eines Zugs nicht genutzt – ob OpenCode das einreiht oder verwirft, ist ungeprüft. | nur Test (Attrappe + Ersatz-Harness-Szene „steps“), nicht live geprüft |
| Codex | `after_step` | `codex exec` liest den Auftrag einmal von stdin; kein Eingabestrom. Seit 21.12.2026 wie OpenCode: nach dem Werkzeugschritt (kein Schritt offen, Sitzung bekannt) `run.stop()` (SIGINT); `codex exec` beantwortet SIGINT/SIGTERM mit `turn/interrupt` wie Esc in der TUI, fertige Schritte bleiben in der Sitzung (Quelle: codex-rs/exec/src/lib.rs, Dezember 2026). Dann `codex exec resume` mit den wartenden Nachrichten. Websuche (`web_search`) meldet beim Abschluss ein leeres `tool_result`, damit der Schritt nicht offen bleibt. | nur Test (Ersatz-Harness/Attrappe), nicht live geprüft |
| Gemini CLI | `end` | `-p` ist einmalig (Hilfe: „non-interactive“), kein Eingabestrom; Verhalten der Sitzungsaufzeichnung bei SIGINT unbekannt → am Ende, dann `--resume`. | wie bisher |
| Grok | `end` | `--single` ist laut Hilfe „Single-turn“, kein Eingabestrom; Abbruchverhalten nicht dokumentiert → am Ende, dann `--resume`. | wie bisher |

**Claude Code nach dem Ergebnis:** Nach dem `result` schließt der Adapter stdin, der Prozess kann aber noch auslaufen
(oder einen weiteren Zug für schon geschriebene Zeilen rechnen). Bis 21.12.2026 wartete eine Nachricht in dieser Zeit mit
„Kommt nach dem Ende des Laufs an“ aufs Prozessende. Jetzt merkt sich der Manager das Zugende (`ActiveRun.turnEnded`,
zurückgesetzt bei `text`/`tool_use` eines neuen Zugs): Kommt danach eine Nachricht, wird der Lauf sofort beendet und mit
`--resume` und der Nachricht fortgesetzt (Anzeige „nach dem Schritt“). Läuft gerade ein weiterer Zug im selben Prozess,
wartet sie auf dessen `result` und geht dann ebenso sofort hinein.

Abläufe im Manager: Bei `after_step` unterbricht `runOnce` nur nach einem `tool_result`, wenn keine Werkzeug-Aufrufe
mehr offen sind (Checklisten-Aufrufe ohne Ergebnis zählen nicht), keine Karte offen ist und die Sitzung bekannt ist;
Fehlermeldungen der CLI nach dem gewollten Abbruch zählen nicht. Mehrere wartende Nachrichten gehen in einem Lauf mit
(Leerzeile getrennt, Reihenfolge bleibt). Stopp verwirft Wartendes sichtbar („nicht zugestellt“).
Anzeige bei `after_step` (OpenCode): „Kommt nach dem laufenden Schritt an“ nur, wenn beim Schreiben ein Werkzeugschritt
offen ist (dann folgt sicher ein Schrittende, nach dem unterbrochen wird). Sonst ehrlich „Kommt nach dem Ende des Laufs an“;
beginnt danach doch noch ein Werkzeugschritt, wechselt die Anzeige auf „nach dem Schritt“ (`runOnce`, `tool_use`).
Gleiche Anzeige auch unter Nachrichten des Koordinators (`thread_message` während eines Laufs, `FromCoordinator.tsx`);
`thread_message` antwortet dem Koordinator je nach Stand „zugestellt“ / „kommt nach dem laufenden Schritt an“ / „kommt
nach dem Ende des Laufs an“ (`sendToThread` gibt `{ delivery }` zurück).

**Rückfall für ältere Claude-CLIs** (z. B. über SSH/Docker, die `--replay-user-messages`/`--input-format stream-json` nicht
kennen): Endet der Thread-Lauf ohne jede Ausgabe mit Code ≠ 0 und nennt stderr „unknown option“/„unrecognized option“ zu
einer dieser beiden Optionen (`isUnknownStreamOptionError`), verschluckt der Adapter Fehler und Exit des Versuchs und
startet **einmal** ohne Eingabestrom neu – wie vor dem Eingabestrom: Auftrag als Text über stdin, stdin danach zu, kein
`run.inject`. Der Ort (Ort ohne Arbeitsordner plus CLI-Pfad) wird bis zum Neustart der App gemerkt
(`ClaudeCodeAdapter.isLegacyCli`); weitere Läufe dort starten gleich ohne, Thread-Läufe werden dort nicht vorgewärmt.
Nachrichten während eines solchen Laufs zeigen „Kommt nach dem Ende des Laufs an“ (der Manager setzt das auch für schon
wartende Nachrichten, wenn der gestartete Lauf kein `inject` hat). Andere Fehler (z. B. eine unbekannte `--effort`) lösen
keinen Rückfall aus. Ersatz-Harness: `FAKE_HARNESS_OLD_CLI=1` lehnt `--replay-user-messages` mit
„error: unknown option '--replay-user-messages'“ (Code 1) ab.

Ersatz-Harness: `scripts/fake-harness/claude` versteht den Eingabestrom (Replay, `user_message_uuids`; Szene
`FAKE_HARNESS_SCENARIO=steps` mit `FAKE_HARNESS_STEPS`, `FAKE_HARNESS_STEP_MS`, `FAKE_HARNESS_ANSWER_MS`;
`FAKE_HARNESS_NO_ACK=1` spielt eine CLI ohne Rückmeldung). `scripts/fake-harness/opencode` hat dieselbe Szene mit Abbruch.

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
- **Sofort geladene Werkzeuge:** Claude Code stellt MCP-Werkzeuge standardmäßig hinter die Werkzeugsuche (ToolSearch). Die
  Kernwerkzeuge in `MCP_UPFRONT_TOOLS` (src/main/mcp/endpoint.ts: Checkliste, Rückfrage, Artefakt/Design anlegen, Whiteboard,
  result_attach, Thread-Werkzeuge des Koordinators) tragen deshalb `_meta["anthropic/alwaysLoad"] = true`
  (`newLeitstandMcpServer` in server.ts); sonst baut ein Agent Entwürfe als lose HTML-Dateien. Browser-, App- und
  übrige Werkzeuge bleiben hinter der Suche, damit der Kontext klein bleibt.
- **Eigenständiges HTML:** Artefakte und Boards laufen ohne Zugriff auf den Arbeitsordner. Beim Speichern über die Werkzeuge
  (artifact_publish/update, design_create/add_board/set_board) bettet `src/main/mcp/inline-assets.ts` lokale Verweise ein:
  `<link rel=stylesheet>` → `<style>`, `<script src>` → Inhalt, Bilder/Schriften (auch `url()` in CSS) → data:-URL. Pfade
  relativ zur Arbeitskopie bzw. zum Projektordner oder absolut; nur Asset-Endungen, keine versteckten Pfade, ≤ 5 MB je Datei,
  ≤ 20 MB je Dokument. Nicht auflösbare Verweise bleiben stehen und kommen als „Achtung“ in die Werkzeug-Antwort.
- **Ergebnis-Dateien nach Artefakten:** Hat ein Lauf ein Artefakt oder Design angelegt oder geändert
  (`threads/artifact-activity.ts`), zeigt er keine automatisch gefundenen Ergebnis-Dateien – nur, was die Harness mit
  `result_attach` anhängt. Sonst landen Zwischenstände (HTML-Entwürfe, Prüf-Screenshots) als Kachel-Flut im Chat.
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

## Live-Artefakte (Stufe 1, `src/main/runtime/`)

Eine HTML-Seite darf Daten aus den Connectors des Nutzers lesen, ohne selbst ins Netz zu dürfen: iframe bleibt
`sandbox="allow-scripts"` (ohne allow-same-origin, ohne allow-popups), CSP bleibt `connect-src 'none'` (`LIVE_CSP` in
`artifact-protocol.ts`: gilt für jede Version mit gültigem `alraune.json`). Normale Seiten und Boards ohne Manifest haben
seit 21.12.2026 `OPEN_CSP`: Skripte, Stile, Schriften, Bilder, Medien, Worker und Netz über `https:` plus `unsafe-eval`
und WebAssembly, damit Designs mit beliebigen Bibliotheken (three.js/WebGL, GSAP, p5 …) und Web-Schriften laufen.

- **Manifest** `alraune.json` im Versionsordner (`…/v<n>/`, neben der Hauptdatei):
  `{runtime: 1, capabilities: {mcp: {servers: [{server, match?, tools: [], write?: []}]}}}`. Streng geprüft
  (`runtime/manifest.ts`: nur bekannte Schlüssel, Connector-Namen wie in validateConnector, Werkzeugnamen, höchstens
  10 Server × 50 Werkzeuge, 16 KB). `match` = Host der Connector-Adresse (exakt oder `*.example.com`, nach `*.` mindestens
  zwei Labels), falls kein
  Connector so heißt wie `server`. Ungültige Datei = keine Fähigkeiten.
- **Anlegen** nur über `artifact_declare` (Thread und Koordinator; Rechte wie `artifact_update`, nur einfache
  HTML-Artefakte, keine Designs): neue Version mit Manifest, ohne `html` mit dem aktuellen Inhalt; `remove: true` legt eine
  Version ohne Manifest an. `artifact_update` mit HTML und Wiederherstellen übernehmen das Manifest (gleiche Prüfsumme →
  die Zustimmung gilt weiter). Die Werkzeugbeschreibung ist die Anleitung für Harnesses (`runtime/declare-tool.ts`),
  die Thread-Regeln verweisen darauf.
- **Protokoll** (`artifact-protocol.ts`): Nur wenn die Version hinter der Adresse ein gültiges Manifest hat, setzt es
  `runtime/page-script.ts` an den Anfang jeder HTML-Datei der Version (nicht im Board-Editor, nicht auf der Druckseite;
  in der iPhone-Vorschau seit Stufe 5 nur lesend, siehe dort). Ohne Manifest bleibt die Antwort byte-gleich.
- **Seite:** `window.alraune.use('mcp')` (und `window.claude.use`, falls frei) → eingefrorenes Objekt mit `callTool`,
  `listTools`, `watchTool(server, tool, input, handler, {refetchInterval ≥ 10 s})` oder `null` (keine Fähigkeit, keine
  Antwort der Oberfläche nach 4 s). Je Seitenaufruf ein neuer `MessageChannel`; der Port geht per `postMessage` an die
  Oberfläche.
- **Oberfläche** (`components/hub/ArtifactRuntime.tsx`, eingehängt in `PageWithPins` und `CurrentFramePreview`): nimmt nur
  Nachrichten mit `event.source` = eigenes iframe, schließt alte Ports, setzt Artefakt-ID und Version selbst und ruft
  `hub.runtime.call`. Bei `consent_required` zeigt sie den Zustimmungsdialog (ein Dialog für gleichzeitige Aufrufe,
  Werkzeuge einzeln abwählbar), bei `server_not_connected` den Hinweis „Connector verbinden“ (Einstellungen → Connectors).
  Oben rechts „Live“: Fähigkeiten, Zustimmung, letzte Aufrufe, „Zustimmung zurücknehmen“. Auch die kleine Vorschau
  (`components/ArtifactPreview.tsx`) hat die Brücke. Der Dialog zeigt die Werkzeugbeschreibung aus der letzten
  Connector-Prüfung und, wer die Seite zuletzt geändert hat.
- **Vermittler** (`runtime/broker.ts`), Reihenfolge: Anfrage prüfen (nur `listTools`/`callTool`, Eingabe als Objekt,
  64 KB) → Manifest der Version (Projekt aus der Datenbank) → erklärt? → unter `write` → abgelehnt → Zustimmung (je
  Artefakt + Prüfsumme, Werkzeug als `server/werkzeug`; gilt nur für bestätigte Herkunft – `local` oder `team:<Autor>`
  für Fassungen aus dem Abgleich, erkannt an der Notiz „Gemeinsam bearbeitet“ – und für die beim Zustimmen gefundenen
  Connector-IDs; sonst wird mit Grund neu gefragt. Wiederhergestellte Fassungen zählen wie ihre Quelle. Die Bestätigung
  gilt je Autor: spätere Fassungen derselben Person mit gleichem Manifest fragen nicht erneut; der Autorname kommt aus
  dem Abgleich und ist dort nicht gesondert signiert geprüft) → Connector im Projekt aktiv (`connectorUpstream`) → Projekt-Sperren
  (`connectorPolicy` deny wie im Connector-Proxy, abgeschaltete Werkzeuge) → 30 Aufrufe/Minute je Artefakt → Werkzeug live
  mit `readOnlyHint === true`, sonst abgelehnt (auch `listTools` zählt zum Limit) → Aufruf mit 15 s Zeitlimit → Antwort höchstens 256 KB. Fehlercodes siehe
  `RuntimeErrorCode` (`src/shared/api/runtime.ts`).
- **Clients** (`runtime/client.ts`): je Connector und Projekt ein MCP-Client über `transportFor` (HTTP, SSE, stdio im
  Projektordner), OAuth vorher auffrischen, Ende nach 3 min Leerlauf bzw. beim Beenden.
- **Ablage** (`runtime/store.ts`, `<dataDir>/runtime/`, lokal, nie abgeglichen): `consent.json`, `log/<artefakt>.jsonl`
  (Werkzeug, Zeit, Status, Dauer, Größe – keine Inhalte, 256 KB), `cache/<artefakt>.json` (letzte Antworten je Aufruf,
  verschlüsselt, 24 h, 2 MB, Schlüssel je Connector-ID statt Manifest-Name). Widerruf löscht Zustimmung und Speicher.
- **Navigation** (`index.ts`, `will-frame-navigate`): Ein Rahmen mit Live-Seite darf nur innerhalb desselben Artefakts
  und derselben Version navigieren – sonst könnte er Daten über die Adresse hinaustragen oder fremdem Code den Kanal
  überlassen.
- **Grenzen (ehrlich):** Was die Seite einmal hat, kann sie innerhalb der Seite anzeigen; mehr Abfluss als über die
  Navigation ist nicht bekannt, aber Bild-URLs bleiben auf `'self' data: blob:` beschränkt und `window.open` ist
  durch die Sandbox gesperrt. `readOnlyHint` ist eine Angabe des Servers – ein Server, der schreibende Werkzeuge als
  lesend ausgibt, wird nicht erkannt. Der Team-Abgleich nimmt `alraune.json` als Nebendatei mit (collab-local.ts);
  eine fremde Fassung verlangt dann eine eigene Zustimmung. Der Gerätewechsel nimmt den ganzen Versionsordner mit. Schreiben über Connectors, Anwesenheit und KI folgen in späteren Stufen.

## Live-Artefakte (Stufe 2): Speicher und Dateien

Das Manifest kennt zwei weitere Fähigkeiten; `mcp` ist nicht mehr Pflicht, mindestens eine muss da sein:
`capabilities.store: {rules?: {"<sammlung>": {read, write}}}` und `capabilities.downloads: true` (gespeichert als `{}`).
Beide brauchen keinen Zustimmungsdialog: Der Speicher enthält nur, was die Seite selbst schreibt, und Dateien gehen nur
über den Speichern-Dialog hinaus.

- **Seite:** `use('store')` → `collection(name)` mit `add`, `doc(id)`, `where(feld, op, wert)` (==, !=, <, <=, >, >=, in,
  array-contains; Punkt-Pfade für verschachtelte Felder), `orderBy(feld, 'asc'|'desc')`, `limit(n ≤ 500)`, `get`,
  `onSnapshot(cb, onError)`; `doc(pfad)` mit `get`, `set(data, {merge})`, `update(data)` (= set mit merge, Punkt-Pfade),
  `delete`, `collection(name)` (Unter-Sammlung), `onSnapshot`; `user.id()`. Einträge kommen als
  `{id, path, data, owner, updatedAt}`. `onSnapshot` liest neu, wenn die Oberfläche `{type:'event', topic:'store'}` schickt
  (UiEvent `artifact.store`: eigene Änderung, anderes Fenster, Abgleich), und meldet nur geänderte Ergebnisse.
  `use('downloads').save(name, inhalt)` → `{saved}` (`mimeType` wird angenommen, wirkt aber nicht); Inhalt Text, `Uint8Array`, `ArrayBuffer` oder `Blob`
  (sonst JSON).
- **Pfade** `sammlung/id[/sammlung/id…]`, höchstens 4 Ebenen, Teile `[A-Za-z0-9_-]{1,64}`. Eine Abfrage liefert nur
  direkte Einträge der Sammlung, keine Unter-Sammlungen.
- **Regeln** je Sammlungspfad mit `*` an den ID-Stellen (`raeume/*/nachrichten`), sonst `"*"`, sonst Standard
  `read: view, write: interact`. Stufen: `view` (alle, die die Seite sehen) < `interact` (bearbeiten; seit Stufe 3 nicht mehr „Nur kommentieren“)
  < `admin` (Besitzer/Admin im Bereich; lokale, nicht geteilte Projekte: immer); `owner` = wer den Eintrag angelegt hat
  (oder admin; Anlegen braucht interact; beim Lesen filtern Abfragen auf eigene Einträge). Die Stufe ergibt sich aus
  `artifactRestriction(projekt, design:<artefakt>)` (`viewer` und `commenter` → view) und `commentAuthority` (moderator → admin) – nie
  aus der Seite. Maßgeblich sind die Regeln der Fassung, die angezeigt wird.
- **Ablage** Tabelle `artifact_store` (Migration `hub-12-artifact-store`, Zeile je Pfad, `value` = JSON
  `{data, owner, by, at}`, `scope` = `store` oder `storeadmin`, gelöscht mit dem Artefakt). Feldnamen `__proto__`,
  `constructor`, `prototype` sind verboten (Zusammenführen im Hauptprozess). Logik in
  `runtime/datastore.ts` (Datenbank, Rechte, Grenzen) und `runtime/store-model.ts` (rein: Pfade, Regeln, Abfragen).
  Grenzen: 64 KB je Eintrag, 5 MB und 10 000 Einträge je Seite, 120 Änderungen pro Minute; Fehlercodes `forbidden`,
  `too_large`, `rate_limited`, `invalid_request`, `not_declared`.
- **Abgleich** (`sync/collab-local.ts`, `sync/collab-model.ts`): je Artefakt zwei Yjs-Dokumente `store:<artefakt>` und
  `storeadmin:<artefakt>` (Sammlungen, deren Schreibregel `admin` ist), Map `records` Pfad → JSON; je Eintrag gewinnt eine
  Fassung, verschiedene Einträge führen sich zusammen. Eintreffendes wird nur für Artefakte desselben Projekts und nur
  mit gültigem Pfad und Format übernommen, und nur aus dem Dokument, in das der Pfad nach den Regeln der aktuellen
  Fassung gehört (Admin-Sammlungen nur aus `storeadmin:`; Schreiben aus der Seite folgt dagegen der angezeigten Fassung).
  Seit Stufe 3 löscht Fehlen nichts mehr: Löschen ist ein Grabstein (`deleted: true`, siehe unten); Verworfenes und nach
  einem Regelwechsel im bisherigen Bereich Stehendes bleibt so stehen und wird auch nicht als gelöscht weitergegeben. Weil jedes Gerät den Speicher unabhängig anlegt, wird er –
  anders als Docs – schon vor dem ersten Holen ins Yjs-Dokument übernommen (`collab.ts`, `onlyKnown`). Ohne Konto bleibt der Speicher auf dem Gerät; der Gerätewechsel nimmt ihn nicht
  mit (`HANDOFF_EXCLUDED_TABLES`).
- **Dateien** (`broker.ts` → `savePageFile`/`askSavePath` in `hub/download.ts`, derselbe Speichern-Dialog wie
  „Herunterladen“): Dateiname ohne Pfad und Steuerzeichen, Endungen `txt csv tsv json md xml ics vcf pdf png jpg jpeg gif
  webp xlsx docx pptx` (kein `zip`: entpackte Programme trügen keine Quarantäne-Markierung), höchstens 25 MB, 10 pro Minute, Eintrag im Protokoll. Den Speicherort erfährt die Seite nicht.
- **Oberfläche:** „Live“ erscheint auch ohne Connectors und nennt Speicher und Dateien; `hello` trägt die Fähigkeiten
  und `userId`.

## Live-Artefakte (Stufe 3): Team

- **Gäste und Lese-Links:** keine Fähigkeiten. `versionCtx` (broker.ts) liefert für die Rolle `guest` im Bereich und für
  Seiten aus Lese-Links (`hub_artifact_meta.source = 'link'`) nichts – `use(...)` gibt `null`. `link-import.ts` übernimmt
  ohnehin kein `alraune.json`.
- **Zustimmung je Person:** `consent.json` merkt das Konto (`account`, `storeUserId`); meldet sich auf dem Gerät jemand
  anderes an bzw. ist das Projekt mit anderem Konto geteilt, wird mit `askAgain: 'account'` neu gefragt. Zustimmungen
  werden nicht zwischen Geräten abgeglichen.
- **Connectors je Betrachter:** Das Manifest wird auf die Connectors des eigenen Geräts abgebildet (Name, sonst `match`).
  Fehlt einer, zeigt die Oberfläche „Verbinde „X“ (host) mit deinem eigenen Konto“ samt Knopf zur Connector-Seite; ist er
  eingerichtet, aber im Projekt aus, „In diesem Projekt einschalten“ (`inactive` in der Antwort).
- **Schreibende Werkzeuge** (nur die unter `write`; Werkzeuge unter `tools` ohne `readOnlyHint` bleiben abgelehnt): Im
  Zustimmungsdialog einzeln anwählbar (Standard: aus), Warnung, wenn die Seite aus einem Connector liest und in einen
  anderen schreibt. Jeder Aufruf antwortet `confirm_required`; die Oberfläche zeigt „Änderung bestätigen“ mit der Eingabe
  und ruft `hub.runtime.confirmWrite` – das gibt genau diesen Aufruf (Werkzeug + Eingabe) 60 s lang einmal frei. Schreibaufrufe
  werden nie zwischengespeichert, `cache: 'only'` liefert `null`; im Protokoll Status `write`, ohne Inhalt.
- **Ändern ohne Nachfrage** (`shared/live-write.ts`): erlaubt nur, wenn die eigene Einstellung `runtime.liveWrites`
  (Einstellungen › Live-Seiten, Standard `confirm`) auf `auto` steht und – bei Org-Projekten – die Richtlinie auf
  `auto`; die Richtlinie macht es also nur strenger (`RuntimeInfo.autoWrite`). Dann bietet der Zustimmungsdialog das
  Häkchen „Änderungen dieser Seite ohne Nachfrage erlauben“ (nur ausdrücklich, `consent.autoWrite`), der Bestätigungsdialog
  „künftig ohne Nachfrage“. Schreibende Werkzeuge und fetch-Methoden außer GET/HEAD laufen dann ohne `confirm_required`;
  geprüft wird bei jedem Aufruf, wird Einstellung oder Richtlinie strenger, fragt es wieder. Das ältere `alwaysWrite`
  je Werkzeug wirkt nur noch unter denselben Bedingungen. iPhone bleibt nur lesend.
- **Speicher im Team** (`sync/store-sig.ts`): Jeder Eintrag in geteilten Bereichen trägt `sig` = Ed25519 von `by` über
  `alraune-store-v1`, Projekt, Artefakt, Bereich (`store`/`storeadmin`), Pfad, owner, by, at, deleted und BLAKE2b(data).
  Signiert wird beim Senden (`engine.push` → `stampStoreRecords`, nur eigene Einträge, `local` wird zum Konto).
  Beim Eintreffen (`engine.materializeCrdt` → `writeLocal(storeCheck)` → `checkIncomingStore`) gilt: Signatur muss passen
  (unbekannter Schlüssel → später erneut), `at` muss neuer sein als lokal, `by` muss schreiben dürfen (owner/admin/editor),
  Admin-Sammlungen und `storeadmin:` nur owner/admin, `owner`-Sammlungen: owner bleibt, ändern/löschen nur owner oder
  admin. Unsignierte Einträge (Stufe-2-Apps) werden nur neu angelegt, nie zum Überschreiben oder Löschen angenommen.
  Ins Yjs-Dokument geht ein lokaler Eintrag nur, wenn er neuer ist als dort (bei gleicher Zeit: signiert ersetzt
  unsigniert) – ein Gerät, das eine neuere Fassung nicht übernommen hat, überschreibt sie so nicht mit seiner alten.
  Zwei Ausnahmen, damit sich kein Pfad einfrieren lässt: Eine gemeinsame Fassung mit `at` mehr als einen Tag in der
  Zukunft zählt nicht als neuer, und eine Fassung, die dieses Gerät verworfen hat (Pfad + Fingerabdruck in der
  Einstellung `sync.storeRejected`, höchstens 1000 je Dokument), überschreibt der eigene Stand beim nächsten Schreiben;
  wird eine Fassung an dem Pfad später angenommen, fällt er aus der Liste.
  Unsignierte Einträge unter eigenem Konto oder `local` werden nie angenommen (sonst signierte das Gerät sie als eigene);
  unbekannte Konten warten nur, solange die Mitgliederliste unvollständig ist; `at` mehr als einen Tag in der Zukunft
  wird verworfen.
  **Löschen** ist ein Grabstein (`{data: {}, deleted: true}`): Lesen und Abfragen zeigen ihn nicht, er zählt zur Größe
  (5 MB), nicht zur Zahl der Einträge; aufgeräumt werden Grabsteine noch nicht.
  **Grenzen beim Eintreffen:** Neues und Gewachsenes wird nur bis 10 000 Einträge / 5 MB übernommen, älteste (`at`, dann Pfad) zuerst –
  auf allen Geräten gleich, ein Gerät, das viel Neues schickt, verdrängt keinen Bestand.
- **Rechte an der Seite gelten für den Speicher:** `share.setArtifactRight` setzt eine Einschränkung an `design:<id>` auch
  an den Marken von `store:<id>` und `storeadmin:<id>` (der Server kann die Marken nicht verbinden). „Nur lesen“ und
  „Nur kommentieren“ an der Seite heißen: Speicher lesen ja, schreiben nein.
- **Private Daten je Person:** Sammlungen unter `users/<eigene Kennung>/…` liest und schreibt nur diese Person (auch Admins
  nicht fremde, Manifest-Regeln gelten dort nicht; wer nur lesen darf, schreibt seine eigenen). Bereich `private` in
  `artifact_store`, eigene Grenze; nie im Yjs-Dokument des Projekts, Eintreffendes unter `users/` wird verworfen.
- **Grenzen (ehrlich):** Signaturen prüft nur die App; ein Stufe-2-Gerät prüft nichts. Private Daten bleiben vorerst auf
  dem Gerät (nicht über den privaten Bereich zwischen eigenen Geräten abgeglichen). Wird ein Admin herabgestuft, bleiben
  seine früheren `storeadmin`-Einträge gültig (geprüft wird beim Eintreffen). Bestandsrechte an `design:` aus der Zeit
  vor Stufe 3 gelten für den Speicher erst, wenn sie neu gesetzt werden; bis dahin sperrt die App lokal. Die drei
  Rechte-Aufrufe je Seite laufen nacheinander, nicht als Einheit (bricht einer ab: erneut setzen). Private Daten, die
  vor der Anmeldung unter `users/local/` entstanden sind, sind danach nicht mehr erreichbar.
- **Server: Admin-Speicher** (`yjs-s`, `packages/protocol/src/wire-share.ts`): `storeadmin:` geht als eigenes Präfix
  hinaus, sobald der Server `features: ['store-admin-entries']` in `/v1/info` meldet (sonst wie bisher `yjs-a`). Der
  Server nimmt `yjs-s` beim Anhängen und Verdichten nur von owner/admin an (`server/src/rights.ts`
  `checkStoreAdminWrite`); Artefakt-Rechte gelten an der Marke wie bei `yjs-a` (`crdtTagOf`). Empfänger nehmen unter
  `yjs-s` nur `storeadmin:`-Inhalt an. Für Nicht-Admins sperrt `engine.refreshRights` `storeadmin:` (nicht senden,
  nicht verdichten). Lesende und Kommentierende im Bereich schreiben ohnehin nur `cmt-a` (`checkSpaceWrite`).
- **Org-Richtlinie „Artefakt-Connectors“** (`OrgPolicies.artifactConnectors {mode: off|read|on|auto, hosts}`, Standard
  `read`, ohne Feld vom Server ebenfalls `read`): verteilt wie „Erlaubte Harnesses“, zwischengespeichert in
  `sync.artifactPolicy` (`sync/artifact-policy.ts`, Projekt → Organisation aus `sync.harnessPolicy`). Der Vermittler
  hält sich daran: `off` nimmt der Seite `mcp` (Prüfsumme bleibt die des erklärten Manifests), `read` lehnt
  `write`-Werkzeuge mit `write_not_allowed` ab, `on` fragt je Aufruf, `auto` erlaubt Ändern ohne Nachfrage (siehe
  oben; die App versteht `auto` über `parseLivePolicy`, ein Server ohne `auto` lehnt das Setzen mit 400 ab), `hosts` lässt nur Connectors mit passender Adresse zu (exakt oder
  `*.domain`; lokale nie) – sonst `blocked`. Gilt nur für `mcp`, nicht für Speicher und Dateien. Eingestellt in der
  Org-Verwaltung unter „Richtlinien“. Ehrlich: eine Regel für kooperative Apps, keine Sperre (wie die Harness-Liste).

## Live-Artefakte (Stufe 4): Raum, Antworten, Claude-Seiten

- **Raum** (`runtime/room.ts`, Fähigkeit `room: { topics? }`): Anwesenheit und kurze Ereignisse zwischen offenen Seiten,
  nichts gespeichert. Jede offene Seite ist eine Instanz (`ArtifactRuntime` vergibt sie je Kanal, `closeInstance` beim
  Schließen); `runtime/ipc.ts` merkt sich die Instanzen je Fenster und räumt sie auch auf, wenn das Fenster zugeht,
  neu lädt oder abstürzt. Räume sind `<artifact>/<name>` (Standard `''`). Auf einem Gerät reicht der Hub direkt weiter. Grenzen:
  Ereignis 16 KB, presence 4 KB, 20/s (Eimer 40), 10 Räume je Seite, 200 Teilnehmer; Herzschlag 15 s, weg nach 45 s.
  Stufen: `view` sendet nur presence, `interact` Ereignisse, Themen mit `admin` nur Besitzer/Admins – geprüft beim
  Absender **und** beim Empfänger (`roomIncoming` mit der Rolle des Absenders aus der Mitgliederliste).
- **Raum über Geräte** (`sync/room-relay.ts`): nur wenn der Server im Live-`hello` `features: ['room-relay']` meldet,
  sonst bleibt alles lokal. Marke = `artifactTag(objekt, 'room:<artifact>/<raum>')`, Inhalt mit dem Inhalts-Schlüssel
  des Objekts verschlossen (aad `alraune-room-v1\n<objekt>\n<marke>`). Der Server (`server/src/live-rooms.ts`) reicht an
  die anderen Verbindungen im selben Raum weiter, stempelt `from: {account, conn}` und meldet `room.left`, wenn eine
  Verbindung geht; betreten dürfen Mitglieder des Bereichs außer Gästen. Der Server verarbeitet je Verbindung der Reihe
  nach, prüft Sendende nach 60 s und alle Zuhörer alle 30 s neu (wer länger als 3 Minuten ungeprüft ist, bekommt nichts).
  Empfangen läuft in der App in einer eigenen, begrenzten Kette (500), getrennt vom Senden.
- **Antworten** (`runtime/ask.ts`, Fähigkeit `ask`): kurze Läufe über `HarnessAdapter.sample` – bisher nur Claude Code
  (`claude -p` mit `--tools ""`, `--strict-mcp-config`, `--setting-sources project`, `--no-session-persistence`,
  `--max-turns 1`, eigene Systemanweisung, Wegwerf-Ordner). Zustimmung im Dialog (eigenes Häkchen), gesperrt, wenn die
  Organisation die Harness nicht zulässt. Grenzen: 32 000 Zeichen rein und raus (`truncated`), eine je Seite zugleich,
  6/min und 60/Tag je Seite, 200/Tag je Gerät (Verlauf in `runtime.askHistory`), 120 s; Abbruch über `signal` und beim
  Schließen der Seite. Zwischenstände kommen als Push `ask.text`.
- **Claude-kompatibel:** `window.claude.use('db'|'room'|'sample'|'user'|…)` (sofern die Seite `window.claude` nicht selbst
  belegt). `db` ist der Speicher mit Momentaufnahmen (`exists`, `data()`), Claudes private Pfade `data/users/<id>/…`
  liegen unter `users/<id>/data/…`. `artifact_declare` nimmt `claude_capabilities` und bildet sie ab
  (`runtime/claude-import.ts`): db-Regeln (`{x}` → `*`, `self` → `owner`), room, sample → ask, mcp (Werkzeuge nach
  lesend/schreibend des eigenen Connectors), downloads; was nicht passt, steht als Hinweis in der Antwort.

## Live-Artefakte (Stufe 5): Netz, Auffrischen, iPhone

- **Netz** (`runtime/fetch.ts`, Fähigkeit `fetch: { allow: [url | { url, methods?, secrets? }] }`, höchstens 20):
  Einträge sind `https://host/pfadpräfix` ohne Port, Zugangsdaten, Query, IP-Literal, `localhost`, `.local` oder
  einteilige Namen. Ein Ziel passt nur, wenn Host gleich ist und der Pfad am Präfix (an einer Grenze) beginnt; kodierte
  Schrägstriche und `..` gelten nicht. Methoden: Standard GET; GET/HEAD laufen nach der Zustimmung frei, alle anderen
  fragen bei **jedem** Aufruf (`confirm_required` mit `confirm` = Methode, Host, Adresse, Körper wie in der Seite – mit
  Platzhalter, nie mit Wert; „immer“ wie bei schreibenden Werkzeugen). Zustimmung je Host (Häkchen im Dialog,
  `consent.hosts`). Org-Richtlinie: `off` → kein fetch, `read` → nur GET/HEAD, `hosts` → nur diese Ziele.
- **SSRF:** Jede Station (auch jede Weiterleitung) wird neu gegen die Liste, die Methode und die Geheimnis-Freigabe
  geprüft, der Name aufgelöst, und **alle** Antworten müssen öffentlich sein (kein Loopback, RFC 1918, CGNAT/Tailscale,
  Link-Local inkl. Metadaten-Adresse, ULA, Multicast, Doku-Netze, IPv4-in-IPv6 inkl. NAT64/6to4). Die Verbindung geht an
  die geprüfte IP (`lookup` festgenagelt, SNI = Host), kein Agent, kein System-Proxy. Höchstens 5 Weiterleitungen;
  303 (und 301/302 nach POST) werden GET ohne Körper.
- **Geheimnisse** (`runtime/secrets.ts`, Einstellungen › „Live-Seiten“): Name, Wert, Hosts; gespeichert
  verschlüsselt mit dem Cipher der Connector-Geheimnisse (safeStorage), die Oberfläche sieht nur Namen und Hosts. Die
  Seite schreibt `{{secret:NAME}}` nur in Header und Körper (in der Adresse abgelehnt). Eingesetzt wird nur, wenn der
  Manifest-Eintrag das Geheimnis nennt **und** der Tresor es für genau diesen Host freigibt – je Station, eine
  Weiterleitung auf einen Host, für den das Geheimnis nicht freigegeben ist, bricht ab. Schreibende Methoden folgen
  307/308 nur auf demselben Host. Antworten (Körper und erlaubte Header) werden nach dem Wert, seiner
  URL- und Base64-Form, JSON-Maskierung und ganzen eingesetzten Header-Werten durchsucht und geschwärzt
  (`[geschwärzt]`, Zähler `redacted`); Binärantworten nach einem Aufruf mit Geheimnis werden abgelehnt.
- **Grenzen und Protokoll** wie mcp: zusammen 30/min, Körper 64 KB, Antwort 256 KB, 15 s, 20 Header. Protokoll mit
  `server: 'fetch'`, `tool: '<METHODE> <host>'` – kein Pfad, keine Query. fetch wird nicht zwischengespeichert.
- **Seite:** `const net = await window.alraune.use('fetch')` → `net.fetch(url, { method, headers, body })` → Objekt mit
  `ok`, `status`, `headers.get()`, `text()`, `json()`, `arrayBuffer()`, `redacted`.
- **Geplantes Auffrischen:** `watchTool` ruft mit `cache: 'watch'`; der Vermittler merkt sich solche lesenden Aufrufe
  verschlüsselt (`runtime/watch/<artefakt>.json`, höchstens 20, je Manifest-Prüfsumme). Im „Live“-Fenster lässt sich
  „Regelmäßig auffrischen“ (15 Min., 1 Std., 4 Std.) einschalten – mit eigener Bestätigung, gespeichert als
  `consent.refresh`; Widerruf oder neues Manifest schaltet es ab. Der 30-s-Takt der Zeitpläne (`hub/scheduler.ts`,
  `onSchedulerTick`) ruft `refreshLiveArtifacts`: nur aktuelle Fassung mit gültiger Zustimmung, nicht wenn das Projekt
  an ein anderes Gerät übergeben ist, über `runtimeCall` mit allen Prüfungen; Ergebnisse nur in den verschlüsselten
  Speicher. Kein Nachholen: das erste Intervall läuft ab Einschalten bzw. App-Start, nur solange die App läuft.
- **iPhone** (`handoff/remote.ts`): Das Vorschau-Token bindet jetzt auch die Fassung; `remoteRuntimeOpen` meldet die
  lesenden Fähigkeiten (mcp, store, fetch). Die Vorschau bekommt dasselbe Laufzeit-Skript; in der App nimmt
  `mobile/src/lib/artifactRuntime.ts` (vor dem Inhalt eingesetzt) die Verbindung an und reicht jede Anfrage über
  `POST /leitstand/remote/artifact-call {token, req}` an den Mac. `remoteRuntimeCall` lässt nur `listTools`, `callTool`
  (keine erklärten Schreib-Werkzeuge, auch nicht mit „immer“), `store.get`/`store.query` und `fetch` GET/HEAD zu;
  Zustimmen geht nur am Mac („Öffne die Seite einmal am Mac und stimme dort zu“). Keine Räume, Antworten, Downloads,
  keine Pushes (Speicher-Ereignisse) auf dem iPhone. Das Token gilt 10 Minuten; danach liefert die Seite „Vorschau
  abgelaufen“ und „Vorschau neu laden“ holt ein frisches.
- **Zustimmung je Host gilt je Station:** Auch eine Weiterleitung auf einen Host, der in der Liste steht, aber abgewählt
  oder von der Organisation gesperrt ist, bricht mit `blocked` ab.
- **Bekannte Grenzen:** Schwärzen erkennt nur die genannten Formen – ein umgerechnetes, gekürztes oder anders kodiertes
  Echo des Geheimnisses bleibt sichtbar; ein Dienst, dem man ein Geheimnis gibt, kann es also zurückspielen. Ältere Apps
  (Stufe 4) kennen `fetch` nicht und halten Manifeste damit für ungültig (die Seite verliert dort alle Fähigkeiten).
- **Konzept: geteilte Verbindung über das Besitzer-Gerät** (nicht gebaut). Ziel: Wer im Team keinen eigenen Connector
  bzw. kein eigenes Geheimnis hat, liest über das Gerät der Person, die die Seite besitzt. Weg: der Raum-Relay aus
  Stufe 4 (verschlossen mit dem Objekt-Schlüssel, Nachrichten bis 24 KB, größere Antworten in Stücken). Ablauf:
  Anfrage mit Artefakt, Fassung, Werkzeug/Adresse und Eingabe → Besitzer-App prüft Mitgliedschaft und Rolle des
  Absenders, eigene Zustimmung des Besitzers **je anfragender Person** (einmal bestätigt, jederzeit widerrufbar), nur
  lesende Aufrufe, eigene Grenzen je Person → führt mit eigenen Zugangsdaten aus und antwortet verschlossen. Geheimnisse
  des Besitzers werden nie für andere eingesetzt (fetch mit `{{secret:…}}` bleibt beim Besitzer). Braucht keinen neuen
  Server-Dienst, nur einen Nachrichtentyp im Raum; offen: Besitzer-Gerät muss online sein, Antworten über den Relay
  zählen gegen dessen Grenzen, und der Server sieht Größe und Zeitpunkt der Anfragen.

## Koordinator meldet sich von selbst (`src/main/coordinator/auto-reply.ts`)

Ist ein Thread fertig (`review`/`done`), scheitert (`failed`) oder hat eine Frage (`needs_you` bzw. `decision_request` eines
Threads, Entscheidung `kind: 'choice'`; Rechte-Anfragen zählen nicht), schreibt der Koordinator ohne Zutun des Nutzers eine
kurze Nachricht in den Projekt-Chat (role `coordinator`, meta `auto: true`, `threadIds`, `threadTitles`; die Oberfläche
hängt darunter je Thread einen Verweis an, `AutoThreadLinks` in `ChatCards.tsx`). Ausgelöst wird nur über eigene
Ereignisse (`thread.finished`, `onDecisionCreated`), nie über `onCoordinatorNote` – Hinweise ohne Weckwunsch lösen nichts aus.

- **Herkunft:** Nur Läufe, die der Koordinator angestoßen hat, bekommen eine eigene Rückmeldung. Der Thread-Manager merkt
  sich je Thread, wer die letzte Eingabe gab (`threadRunOrigin`): Start (`startedBy`), Folgenachricht (`from`),
  Fortsetzen (`resumeThread(…, { by })`: Oberfläche `user`, `thread_resume` `coordinator`; Gerätewechsel und
  Wiederaufnahme nach dem Neustart lassen die Herkunft stehen). Nicht im Speicher (Neustart): letzte Eingabe im Verlauf
  (Nachricht von Nutzer oder Koordinator), ohne jede Eingabe `coordinator`. `thread.finished` trägt `origin`, Fragen per
  `decision_request` lesen sie beim Ereignis. Was der Nutzer direkt im Thread gestartet oder geschrieben hat, verfolgt er
  dort – dafür bleibt es bei der Fertig-Meldung.

- **Bündelung:** Fenster von 25 s ab dem ersten Ereignis; je Thread zählt das letzte Ereignis. Beim Auslösen wird geprüft,
  ob es noch der Rede wert ist (Frage noch offen, Thread noch im Projekt).
- **Nie dazwischen:** Läuft gerade ein Koordinator-Zug des Nutzers, wird nach einem weiteren Fenster neu versucht. Nimmt ein
  Zug des Nutzers die Hinweise mit (`takeCoordinatorNotes` → `onCoordinatorNotesTaken(projectId, taken)`), entfällt die
  eigene Rückmeldung **nur für die Threads, deren Hinweis „Thread … ist beendet“ er mitgenommen hat** (Hinweise tragen
  `threadId` und `finished`). Fragen per `decision_request` legen keinen Hinweis ab und bleiben stehen; leere Liste
  verwirft nichts.
- **Obergrenze:** höchstens 6 eigene Züge je Stunde und Projekt (gezählt werden Starts, auch ausgefallene); darüber bleibt
  es bei der Fertig-Meldung.
- **Abschalter:** Projekteinstellungen → Mitteilungen → „Koordinator meldet sich“ (`ProjectNotifyPrefs.coordinatorAuto`,
  Standard an).
- **Schleifenschutz:** Der Zug läuft in einer eigenen Wegwerf-Sitzung (`threadId` `coordinator-auto:<projectId>`, kein
  `--resume`) **ohne** Leitstand-Werkzeuge und ohne Connectors (`mcp.url` leer, `extraMcp` leer). Er kann also keinen
  Thread starten oder anschreiben und damit kein neues Ereignis auslösen. Claude Code bekommt dafür zusätzlich
  `--strict-mcp-config` ohne `--mcp-config` (lädt auch keine MCP-Server aus der Nutzer-Konfiguration).
- **Kleiner Kontext:** Systemkontext `AUTO_REPLY_ROLE` (wenige Zeilen) und als Auftrag nur `<ereignisse>` (je Ereignis
  Titel, Art, Kurzfassung bis 700 Zeichen) und `<projektstand>` (Projektname, bis zu 5 offene Threads). Keine Historie,
  kein Memory. Die Hauptsitzung erfährt die Rückmeldung beim nächsten Zug über die übliche Kurzfassung (`since`).
- **Ausfall:** Limit (merkt `markHarnessLimited`), Fehler, Zeitüberschreitung (120 s) oder leere Antwort → nur Protokoll,
  keine Meldung im Chat; die Fertig-Karte bleibt.
- **Modell je Harness** (`autoReplyModel`): Harness ist immer die Koordinator-Harness des Projekts. Reihenfolge:
  1. Routing-Regel dieser Harness, deren Name oder Stichwort „Rückmeldung“/„Kurzmeldung“ enthält → deren Modell und Aufwand.
  2. Erstes Modell aus der Modell-Liste der Harness-Erkennung, das nach klein klingt (`haiku`, `flash`, `mini`, `nano`,
     `lite`, `small` – nur als Wortteil nach Anfang, `-`, `/`, `_`, `.` oder `:`; „gemini-2.5-pro“ ist kein „mini“,
     `pickSmallModel`).
  3. Fester Rückfall: Claude Code `haiku`, Gemini CLI `gemini-2.5-flash`. Codex, OpenCode und Grok: kein fester Rückfall
     (Standardmodell der CLI) – für sie hilft eine Regel nach 1.
  Aufwand: jeweils die niedrigste Stufe der Harness (`low`; Gemini ohne Stufen). Ausnahme Claude Code mit Haiku: kein
  `--effort` (ob Haiku den Aufwand annimmt, ist ungeprüft); eine Regel mit ausdrücklichem Aufwand gilt trotzdem.
- **Kosten:** Ereignis `coordinator.auto` mit `costUsd`/Tokens; die Kostenübersicht des Projekts (`review/costs.ts`) zählt
  es ins Gesamt (nicht zu einem Thread). Kontingent: die Parser melden Tokens wie bei jedem Lauf selbst (`reportUsage`,
  Claude Code und Codex). Die normalen Koordinator-Züge (`coordinator.turn`) stehen weiterhin nicht in der Kostenübersicht.
  Bei Codex, Gemini, OpenCode und Grok heißt „ohne Leitstand-Werkzeuge“: kein Leitstand-Server in der Konfiguration;
  eigene MCP-Server aus der Nutzer-Konfiguration dieser CLIs können geladen werden, sind im Koordinator-Modus aber nicht
  freigegeben (nur lesend).

Koordinator-Werkzeuge für Threads (`tools.ts`): `thread_stop` (Grund optional; ruhige Statuszeile im Projekt-Chat
„Thread „X“ angehalten – Grund“, meta `stoppedBy: 'coordinator'`), `thread_resume` (nur Status `stopped`/`failed`, sonst
Hinweis auf `thread_message`; ruhige Zeile im Projekt-Chat „Thread „X“ fortgesetzt“, meta `resumedBy: 'coordinator'`; im
Thread Statuszeile „Vom Koordinator fortgesetzt.“ und der Hinweis als Koordinator-Nachricht – „vom Koordinator“ wie
`thread_message`; mit Hinweis außerdem der Weitergabe-Vermerk `messaged` unter der Nutzer-Nachricht), `thread_rename` (Markdown fällt weg wie beim Anlegen, `plainInline`, höchstens 120 Zeichen). Alle prüfen
Projektzugehörigkeit und Sperre (Projekt und Thread, Gerätewechsel).

Reaktionen (`messages/reactions.ts`, gespeichert in `meta.reactions`): Nutzer schaltet eigene an/aus; Koordinator und
Harness setzen eigene mit `message_react` und nehmen sie mit `message_unreact` zurück. Status-Reaktionen wie bei Claude
setzt die App selbst (Name „Koordinator“): `noteRoutedThread` setzt 👀 an die weitergegebene Nutzer-Nachricht (ein altes ✅
fällt dabei weg); bei `thread.finished` macht `settleRoutedReactions` daraus ✅, sobald alle Threads dieser Nachricht
`review`/`done` sind, und entfernt 👀 nur, wenn einer `failed`/`stopped` ist und keiner mehr läuft. `needs_you` lässt 👀
stehen. `clearThreadWorking` räumt am Lauf-Ende ein vergessenes 👀 der Harness im Thread weg.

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
- **Weitergabe-Zeilen wie bei claude.ai** (`src/main/coordinator/turn-origin.ts`, `src/shared/thread-routing.ts`):
  `sendChat` merkt sich die Kennung jeder Nutzer-Nachricht, `drain` ordnet sie dem Zug zu, der sie beantwortet
  (`beginTurnOrigin`/`endTurnOrigin`). `thread_start` und `thread_message` rufen `noteRoutedThread` und vermerken an der
  **jüngsten** Nutzer-Nachricht des Zugs `meta.routedThreads: [{ threadId, title, action: 'started' | 'messaged' }]` (je
  Thread eine Zeile, „gestartet“ bleibt „gestartet“), danach `message.created` mit der geänderten Nachricht. Der
  Projekt-Chat zeigt darunter „Neuer Thread „…“ gestartet“ bzw. „An Thread „…“ weitergegeben“ (`RoutedThreads` in
  `ChatCards.tsx`, Klick öffnet den Thread, aktueller Titel aus der Thread-Liste). Ein Zug ohne Nutzer-Nachricht (oder ein
  Werkzeugaufruf außerhalb eines Zugs) vermerkt nichts. **Abgleich/Teilen: bewusst lokal** – `routedThreads` und
  `userWords` stehen nicht in `META_KEYS` (`sync/records.ts`), ein empfangenes Update behält sie; auf dem anderen Gerät
  fehlt die Zeile, so wie die Thread-Karten (`thread_card` geht ebenfalls nicht mit).
- **Koordinator-Nachrichten im Thread:** Startauftrag (`startedBy: 'coordinator'`) und `thread_message` stehen mit role
  `coordinator` im Thread; mit dem optionalen Werkzeug-Parameter `user_words` kommt `meta.userWords` dazu. Die Oberfläche
  zeigt sie rechts, gekennzeichnet „vom Koordinator“, die Nutzerworte aufklappbar (`FromCoordinator.tsx`). Die Kennzeichnung
  hängt nur an der Rolle und gilt damit auch auf anderen Geräten; die Nutzerworte bleiben lokal (siehe oben).
- **Direkt im Thread geschrieben:** `sendToThread(…, { from: 'user' })` und ein direkt gestarteter Thread (`startedBy` nicht
  `coordinator`, nicht „Ohne Projekt“) legen per `pushCoordinatorNote(projectId, note, { wake: false })` einen Satz für den
  nächsten Koordinator-Zug ab („Der Nutzer hat direkt im Thread geschrieben: „Titel“ (thr_…) – erster Satz“, ohne
  Anhang-Block, höchstens 200 Zeichen). `wake: false` heißt: reiner Kontext, kein Anlass für einen eigenen Zug – wer auf
  `onCoordinatorNote` hört, um Züge anzustoßen, prüft das. Zurzeit hört dort niemand mit einem Zug (die eigene Rückmeldung
  hängt an `thread.finished`/Entscheidungen); der Schalter ist die Abmachung für spätere Zuhörer. `from: 'user'` kommt auch über den Dispatcher (Doc-Kommentar an
  einen Thread); auch das meldet einen Satz.
- **Harness-Verfügbarkeit für den Router:** `routing/availability.ts` liest `listHarnesses()` aus `harness/registry.ts`
  (oder einen per `setHarnessInfoProvider` gesetzten Anbieter). Limits: `markHarnessLimited(harness, resetsAt?)`.
- **MCP-Server:** `getMcpEndpoint({ projectId, threadId })` liefert `http://127.0.0.1:<port>/mcp?project=…&thread=…` und das
  Bearer-Token. Rechte-Abfrage: `--permission-prompt-tool mcp__leitstand__permission_request`; Antwort ist Text-JSON
  `{"behavior":"allow","updatedInput":…}` bzw. `{"behavior":"deny","message":…}`. Lange Werkzeugaufrufe (Entscheidungen)
  blockieren, bis du antwortest – für Claude Code ggf. `MCP_TOOL_TIMEOUT` hoch setzen.

## Kommentar-Pins auf Markdown und PDF (src/renderer/src/components/hub/DocPins.tsx)

- Markdown-Pins hängen an einem Block (`block:N`, Index über h1–h6, p, li, pre, blockquote, td, th, img), PDF-Pins an einer
  Seite (`page:N`, Lage in pt von oben links). `library.ts` prüft beide Anker; ältere Versionen zeigen weiter die alte Vorschau.
- Markdown zeigt jede Ansicht gerendert (Inhalts-Panel, Vorschau-Dialog, Detailansicht, Ergebnisdateien eines Threads),
  nie als Rohtext. Die abgelegte Vorschauseite (`index.html` neben der Quelle, für iPhone-Vorschau und iframe) setzt
  `hub/markdown-page.ts` mit micromark/GFM; ältere Rohtext-Seiten rendert das Artefakt-Schema beim Ausliefern aus der Quelle neu.
- PDFs rendert `pdfjs-dist` (devDependency, wird gebündelt). Seiten zeichnen erst in Sichtnähe und geben die Leinwand fern
  wieder frei. CMaps, Standardschriften, wasm und ICC-Profile kopiert das Vite-Plugin `pdfjsAssets()` in
  `electron.vite.config.ts` nach `out/renderer/pdfjs/`; die Daten kommen über `hub.artifacts.pdfData` (nur .pdf, ≤ 64 MB).

## Fernsteuerung durch die iPhone-App (src/main/handoff/remote.ts)

Die App unter `mobile/` ist eine Fernbedienung: Auf dem iPhone läuft keine Harness. Sie spricht direkt im Tailnet mit dem
Peer-Server des Gerätewechsels (eigene Tailscale-IP, Port 47821, `x-leitstand: 1`, kein `Origin`).

- `POST /leitstand/remote/call {channel, args}` → `{result}` bzw. Status ≠ 200 mit `{error}`. Nur Kanäle aus `REMOTE_CHANNELS`;
  `sanitizeArgs` prüft je Kanal und schneidet ab, was die App nicht setzen darf (Harness-Wechsel bei `threads.send`,
  `threadIds` bei `handoff.start`, alles außer Titel/Prompt/Harness/Modell/Aufwand bei `threads.start`; Modell und Aufwand
  nur als schlichte Namen, nie wie ein CLI-Schalter). Die Handler sind dieselben wie für die Oberfläche (`localHandler` aus
  `ipc/handle.ts`); Sperren (`lockedByDevice`) prüfen sie selbst.
- `GET /leitstand/remote/events?after&boot&wait` – Long-Poll (≤ 25 s) über einen Ringpuffer der UiEvents (nur die
  `FORWARDED_EVENTS`). `bootId` wechselt mit jedem Start; Überlauf, fremde bootId oder kleinerer Zähler → `reset: true`,
  die App lädt alles neu. Text-Deltas werden an den letzten, noch nicht abgeholten Delta derselben Nachricht angehängt.
- `remote.status` (CPU aus loadavg, Speicher, aktive Threads) beantwortet die Brücke selbst, ohne IPC-Kanal.
- Seit 2026-12-20 außerdem: Chats ohne Projekt (`inbox.ensure`), Modell wechseln, Thread umziehen, Artefakt-Versionen,
  -Kommentare („Ändern lassen“) und -Miniaturen, Connectors/Skills/Plugins an- und ausschalten, Routing-Regeln,
  Kontingente und Berechtigungen (nur lesen) sowie Anhänge hochladen (`attachments.data*`, Stücke als Base64 ≤ 192 KiB,
  Dateiname ohne Pfad und ohne Punkt am Anfang). `trimResult` schickt Connectors ohne Befehle, URLs und Umgebung und
  Berechtigungen ohne Ordner- und Werkzeuglisten.
- Artefakt-Vorschau: `POST /leitstand/remote/artifact-token {artifactId}` (mit Header) → Token für 10 min, gebunden an den
  Tailscale-Knoten. `GET /leitstand/artifact/<token>/<pfad>` ist der einzige Pfad ohne `x-leitstand`-Pflicht, weil die
  WebView der App für Unterressourcen keinen Header setzen kann; `whois` gilt weiter. Auflösung und CSP wie beim Schema
  `leitstand-artifact://` (`readArtifactForRemote` in `artifact-protocol.ts`), ohne Editor-, Abspiel- und Druck-Zusätze.
- Schreibende Aufrufe landen als Ereignis `remote.call` (Kanal, Gerätename) im Protokoll.
- **Vertrauensmodell (Entscheidung 2026-12-19):** Jedes Gerät mit demselben Tailscale-Login darf steuern, also Threads
  starten (= Code ausführen) und Freigabe-Karten beantworten. Das ist dieselbe Grenze wie beim Gerätewechsel, der schon
  Projekte einspielen und Threads fortsetzen lässt. Abschalten: Einstellungen → Geräte → „Steuerung vom iPhone“
  (`remote.enabled`, Standard an; aus → alle `/leitstand/remote/…` mit 404). Kopplung je Gerät kommt später.
- Der Vertrag der App (`mobile/src/api/contract.ts`) spiegelt Typen aus `src/shared`; `tests/remote-bridge.test.ts`
  prüft Kanäle, Harnesses, Status, Labels, Port, Inbox-Kennung, Anhang-Format und Berechtigungsstufen gegen den Desktop.
  Sync-Rückfall und echte Push-Mitteilungen (APNs) sind noch nicht gebaut; die App meldet lokal, solange sie Events bekommt.

## Geplante Aufgaben (`src/main/hub/scheduler.ts`, `schedule-tools.ts`)

- Ein Planer für alles Wiederkehrende, Takt 30 s im Hauptprozess, sichtbar unter Bibliothek › Geplante Aufgaben.
  Rhythmus `daily`/`weekly` (lokale Uhrzeit) oder `interval` (alle N Minuten, mindestens 5, auf volle Minuten gerundet).
- Ziel je Lauf: `coordinator` (Projekt-Chat), `thread` (je Lauf ein neuer Thread) oder `followup` (Nachricht an einen
  bestehenden Thread, `target_thread_id`). followup-Nachrichten gehen mit `from: 'schedule'` an `sendToThread`: Rolle user,
  `meta.scheduled`, aber kein Koordinator-Hinweis je Lauf. Ist der Ziel-Thread gelöscht, schaltet sich die Aufgabe aus.
- Threads und Koordinator legen Aufgaben über MCP an: `schedule_create`, `schedule_list`, `schedule_delete`. Im Thread ist
  das Ziel standardmäßig dieser Thread (followup), beim Koordinator der Projekt-Chat. `created_by` hält fest, wer angelegt hat.
- Claude Codes eigene Zeitpläne (`CronCreate`, `CronList`, `CronDelete`, `ScheduleWakeup`) sind mit Leitstand-MCP per
  `--disallowedTools` gesperrt (`HARNESS_CRON_TOOLS` in `mcp/endpoint.ts`): sie enden mit dem Prozess und wären in
  Alraune unsichtbar. Thread- und Koordinator-Regeln verweisen auf `schedule_create`.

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
- **Thread löschen** (`threads/delete-thread.ts`, `threads.delete`; Seitenleiste „···“/Rechtsklick an jedem Chat, Titelmenü im
  Thread, immer mit Rückfrage): nicht bei laufendem Thread (aktiver Lauf oder running/queued), nicht wenn Chat oder Projekt auf
  einem anderen Gerät liegt, nur bei lokalen Projekten, und nie mit eigenem Git-Worktree (erst übernehmen oder verwerfen).
  Weg sind Thread, Nachrichten, Checkliste, Karten, Routing, Harness-Sitzungen (CASCADE), Ereignisse (Kosten) und Werkzeug-Bilder;
  Artefakte bleiben in der Bibliothek (thread_id NULL). Der Chat-Ordner `<Daten>/scratch/<threadId>` geht in den Papierkorb
  (`shell.trashItem`). Der Abgleich löscht auf anderen Geräten nichts; die Tabelle `deleted_threads` sorgt nur dafür, dass
  `applyRecord` Thread und Nachrichten aus fremden Logs hier nicht neu anlegt (wandert beim Gerätewechsel nicht mit).
- **Eigene Nachricht löschen** (`messages/delete.ts`, `messages.delete`; „···“ in der Hover-Leiste, mit Rückfrage): nur
  `role = user`, nicht während des Schreibens, nicht wenn Projekt oder Chat auf einem anderen Gerät liegen. Die Zeile verschwindet
  aus `messages`; die Sitzung der Harness bzw. des Koordinators kennt den Text weiterhin. Ereignis `message.deleted` (vorläufige
  Listen), dazu `thread.updated` bzw. `chat.changed`; Löschmarke `deleted_messages` wie bei Threads.
- **Eigene Nachricht bearbeiten** (`messages/edit.ts`, `messages.edit`; Stift in der Hover-Leiste öffnet ein Feld an Stelle der
  Blase mit „Abbrechen“/„Speichern“, Enter speichert, Escape bricht ab): nur `role = user`/`kind = text`, gleiche Sperren wie
  Löschen. Nur der sichtbare Text ändert sich, Aufträge und Anhänge bleiben. Die Sitzung lässt sich nicht zurückspulen und es
  startet kein neuer Lauf: `meta.edit` (erste Fassung, `noted`) geht beim nächsten Zug einmal als Hinweis mit
  (`takeEditHints`, angehängt an `takeReactionHints`). Die Leiste zeigt „· bearbeitet“.
- **Angeheftete Dateien** (`pins.ts`, Tabelle `project_pins`, wandert beim Gerätewechsel mit): Pfad relativ zum Projektordner,
  geprüft per realpath (kein Symlink-Ausbruch, nicht `.git`). `buildProjectContext` nennt die Pfade (keine Inhalte) als Abschnitt
  „Angeheftete Dateien“ – damit sehen Koordinator und Threads sie.
- **Speicher** (`storage.ts`, `projects.storage`): Größen per `du -sk` (eigener Prozess). Worktrees, Artefakte, Vorschaubilder,
  Verlauf (Textmenge von messages/events in der DB). Aufräumen (`projects.cleanWorktrees`) nur nach Rückfrage, nur Ordner unter
  `worktrees/<projectId>/`, die kein Thread nutzt, die git als Neben-Worktree kennt, mit `leitstand/*`-Branch und ohne
  uncommittete/ungetrackte Dateien; `git worktree remove` ohne `--force`, Branch bleibt.
- **Harness verbinden** (`harness/binaries.ts`): eigener CLI-Pfad je Harness (Einstellung `harness.binaryPaths`, nur dieses Gerät),
  von `findBinary` bevorzugt. „Im Terminal anmelden“ öffnet nur Terminal.app und legt den Login-Befehl in die Zwischenablage.

## Browser für Tests (`src/main/browser/router.ts`)

Einstellung `browser.engine` (Einstellungen › Rechte): `builtin` (Standard, eigenes Electron-Fenster je Thread),
`chrome-profile` (eigenes Test-Chrome: Chrome for Testing, ein eigenes Programm mit eigenem Dock-Symbol, nie das
installierte Google Chrome; `chrome-for-testing.ts` lädt es bei Bedarf von den offiziellen CfT-Endpunkten nach
`userData/chrome-for-testing`, nur von `storage.googleapis.com/chrome-for-testing-public/`, MD5 aus `x-goog-hash` geprüft,
ohne Weiterleitungen, Abbruch nach 30 s Stillstand. Profil `userData/test-chrome-profile`, Start über
`--remote-debugging-pipe`, ohne `--use-mock-keychain` – CfT nutzt den eigenen Schlüsselbund-Eintrag „Chromium Safe
Storage“. Beendet nach `browser.testChromeIdleMinutes` (Standard 10) ohne Browser-Werkzeug, beim Wechsel der Einstellung
und beim Beenden von Alraune, zur Not per `kill` in `process 'exit'`. Das alte `userData/chrome-profile` bleibt liegen) oder `chrome-user` (laufendes Chrome des Nutzers, Chrome 144+: Port aus
`DevToolsActivePort` im Standard-Profilordner, WebSocket, Zustimmungsdialog in Chrome). Eigene CDP-Anbindung ohne
Abhängigkeit (`cdp.ts`). Alraune öffnet je Fensterschlüssel einen eigenen Tab: standardmäßig im Hintergrund im vorderen
Chrome-Fenster (`Target.createTarget` mit `background`, ohne Fokus zu nehmen; ohne offenes Fenster ein neues), Startadresse
`about:blank#alraune-<zufall>` – darüber erkennt die Erweiterung den Tab und legt nur ihn in die Gruppe „Alraune“ (eine
Gruppe je Fenster; das ganze Fenster nur bei `chromeOwnWindow`). Die Zuordnung Kennung → Tab-ID hält die Erweiterung nur
im Speicher: nach Neuladen der Erweiterung werden schon offene Agenten-Tabs nicht mehr gruppiert. Brückenprotokoll 2;
Erweiterungen mit Protokoll 1 bekommen bei Tabs keine `chromeWindowId` (sie würden das ganze Fenster gruppieren).
Einstellung `browser.chromeWindowPerThread` = eigenes Fenster je Thread. Hintergrund-Tabs bekommen
`Emulation.setFocusEmulationEnabled` und `Page.setWebLifecycleState active`. Andere Tabs fasst Alraune nie an (keine
Target-Erkennung); beim Beenden schließt es nur eigene Tabs.

Regel für Threads (`own-browser-rule.ts`, in Thread- und Koordinator-Anweisungen): Browser-Arbeit über die
Alraune-Browser-Werkzeuge, nicht „Claude in Chrome“; eigene Automatisierung nur auf Verlangen und nie mit dem installierten
Google Chrome. Claude Code startet in Threads und beim Koordinator mit `--no-chrome`.

- Projekte mit „Netzwerk: ablehnen“ laufen immer im eingebauten Browser: WebSocket, Service Worker und WebRTC laufen an
  Fetch des Chrome-Tabs vorbei. Wechselt ein Projekt auf „ablehnen“, schließt der Router dessen Chrome-Tabs.
- Ein Wechsel der Einstellung schließt alle offenen Browser-Fenster und -Tabs.
- Schutzregeln im Chrome-Treiber: Hauptseite über `Fetch.requestPaused` (blockiert mit `Aborted`, die alte Seite bleibt),
  Skripte in `Page.createIsolatedWorld`, neue Fenster werden wartend angehängt, geschlossen und – wenn erlaubt – im
  eigenen Tab geöffnet. Downloads und Berechtigungen: im eigenen Profil global verweigert; im Chrome des Nutzers werden
  Antworten mit Anhang abgebrochen, Berechtigungs-Abfragen kann nur der Nutzer selbst beantworten.
- Chrome mit eigenem Profil startet mit `--no-startup-window`: kein leeres Startfenster, nur die Fenster der Threads.

### Zuschauen (`src/main/browser/overlay.ts`)

Einstellung `browser.overlay` (Standard an, „Cursor und Status anzeigen“): service.ts setzt vor jedem Schritt eine
Statusleiste („Alraune steuert diesen Tab – <Thread>“ + Schritt) in die Seite und lässt vor Klick/Tippen einen Cursor
zum Element gleiten (420 ms), mit Rahmen und Klick-Puls. Gleicher Weg in allen Treibern: Skript in der isolierten Welt,
Host `<alraune-overlay>` an `<html>` mit geschlossenem Shadow-Root, `pointer-events: none`. Nicht im Snapshot
(der liest `body`), vor dem Bildschirmfoto für den Agenten ausgeblendet. Nach einer Navigation setzt der nächste Schritt
es wieder ein. Fehler im Overlay lassen kein Werkzeug scheitern; aus = keine Skripte, keine Wartezeit. Die Seite kann den
Host im DOM sehen (nicht hinein).
Wird das Fenster schmaler oder die Seite gescrollt, wandern Rahmen und Cursor mit dem Element.

### Chrome-Erweiterung (`extensions/chrome`, `src/main/browser/extension-bridge.ts`)

Optional, Alraune braucht sie nicht. Manifest V3 mit nur `sidePanel`, `tabGroups`, `tabs`, `nativeMessaging` – keine
Seitenrechte, keine Inhaltsskripte; Seiten steuert und bemalt nur Alraune (Overlay oben, nie doppelt). Zeigt je Thread,
der den Browser nutzt, eine Karte in der Seitenleiste (Schritt, Verlauf, Vorschaubilder, Stopp, „Fenster zeigen“,
Nachricht an den Thread), legt Agenten-Tabs in die blaue Tab-Gruppe „Alraune“, zählt arbeitende Agenten am Symbol.
Feste Erweiterungs-ID über `key` im Manifest (`ALRAUNE_EXTENSION_ID`).

Weg: Erweiterung ⇄ Native Messaging ⇄ Host-Programm (`extensions/native-host/alraune-bridge-host.cjs`, läuft mit
`ELECTRON_RUN_AS_NODE` der App) ⇄ Unix-Socket im Datenordner (Ordner 0700, Socket 0600) ⇄ Alraune. Kein TCP-Port. Erste
Anmeldung: Host schickt `auth` mit Nonce, Alraune antwortet mit HMAC(Token, Nonce), dann `hello` mit HMAC des Hosts über
Alraunes Nonce – das Token aus `extension-bridge.json` (0600) geht nie über die Leitung (ältere Hosts: `hello` mit Token);
sonst trennt Alraune. Die Erweiterung sieht das Token nie. `hello.location` (aus `alraune-location.json` der Kopie) zeigt
eine Erweiterung aus einem alten Datenordner an. Popup (`popup.js`, 340 px): Status-Pille, je arbeitendem Agent eine Zeile mit
Harness-Logo (`harness-icons.js`, erzeugt aus `brand-icons.ts`), Schritt und Stopp; Klick öffnet die Seitenleiste bei
diesem Thread (`sidepanel.html#<Schlüssel>`). „Alraune öffnen“ über `alraune://open`. Symbolleisten-Icon ohne Kachel, hell
oder dunkel nach System (setzen Popup/Seitenleiste). Bilder aller Zustände: `scripts/shoot-extension-popup.cjs`. Chrome startet den Host nur für `allowed_origins` = diese ID. Erlaubt sind
nur `stop` (wie der Stopp-Knopf, plus Fenster schließen), `focus` und `message` (wie eine Nachricht des Nutzers, nur an
Threads mit Browser-Lauf). Datenquelle ist `live.ts` (service.ts meldet jeden Schritt; Fenster-ID über
`Browser.getWindowForTarget`, nur Chrome-Modi). Eingerichtet wird nur auf Klick (Einstellungen → Browser für Tests →
Chrome-Erweiterung): Host + Start-Skript in den Datenordner, Host-Manifest ins Alraune-Test-Chrome und in jeden
installierten Chromium-Browser (Chrome samt Kanälen, Chromium, Edge, Brave, Vivaldi, Arc; `native-host-targets.ts`),
Erweiterung nach `<Datenordner>/chrome-extension` zum Laden im Entwicklermodus. Danach frischt jeder Start das alles still
auf (`refreshNativeHost`: App verschoben, Update, Datenordner-Umzug). Windows: Manifest im Datenordner, Registry-Schlüssel
unter HKCU, `.bat` als Start-Skript, benannte Pipe statt Socket. `allowed_origins` nimmt zusätzlich eine Store-ID
(`ALRAUNE_STORE_EXTENSION_ID`). Was getestet ist und was für den Web Store fehlt: `docs/ERWEITERUNG-VERTEILEN.md`.
Test-Instanzen schreiben nie in echte Browser. Prüflauf: `scripts/check-chrome-extension.cjs` (Chrome for Testing, eigenes Profil).
