# Alraune – architecture and rules for parallel work

(Until December 2026 the app was called "Leitstand"; code, repo and internal identifiers still use that name – see docs/BRANDING.md.)

Native macOS app (Electron 45 + electron-vite 6 + React 19 + Tailwind 4 + TypeScript 7).
Data in SQLite (better-sqlite3) in the main process. Plan: `docs/plan.txt`. Design: `docs/design/*.dc.html`
(HTML mockups; the inline styles are the source of truth for colors, spacing and font sizes).

## Folders

```
src/shared/types.ts        Domain types (Project, Thread, Message, Decision, RoutingRule, Device, UiEvent …)
src/shared/ipc.ts          IPC contract LeitstandApi: channel name → signature. The UI calls window.leitstand.invoke(channel, …)
src/shared/steps.ts        Thread history: tool calls, their output, browser/simulator cards and tool images between two answers
                           become one line ("23 steps"); copy for the iPhone in mobile/src/lib/steps.ts, tests/steps.test.ts compares
src/shared/api/*.ts        Channels and types per feature area (phase2, browser, locations, hub), mixed into LeitstandApi
src/preload/               Bridge (invoke, onEvent, onPty)
src/main/index.ts          App start, windows, registers IPC modules
src/main/context.ts        initContext/getCtx/getRepo (without Electron, testable)
src/main/db/               schema.ts (base migrations), migrations/*.ts (migrations per area), repo.ts (Repo class, synchronous)
src/main/bus.ts            emitUi(UiEvent) → all windows; internal EventEmitter
src/main/services/         decisions.ts (create/answer/wait), memory.ts (save, buildProjectContext, syncRoutingDoc),
                           startup.ts + starters.ts (register background services)
src/main/ipc/              handle.ts (typed ipcMain.handle), core.ts (app, projects, memory, decisions, artifacts)
src/main/harness/          types.ts (HarnessAdapter, HarnessEvent, WorkLocation) + adapter per CLI, login.ts (login commands, recheck)
src/main/threads/          manager.ts (contract: startThread/sendToThread/stopThread/resumeThread), worktrees, PTY, ipc.ts,
                           inbox.ts ("No project": hidden project prj_inbox, one folder per chat <data>/scratch/<threadId>,
                           no coordinator, never a move target, not in projects.list)
src/main/mcp/              endpoint.ts (contract: getMcpEndpoint, tool names), server
src/main/routing/          service.ts (contract: resolveRouting/recordRoutingDecision/recordHarnessSwitch), router
src/main/coordinator/      Coordinator (Agent SDK), ipc.ts (chat.*, routing.*)
src/main/handoff/          service.ts (contract), device handoff via Tailscale, ipc.ts (devices.*, handoff.*, remote.*),
                           remote.ts (remote control by the iPhone app and other computers on the peer server),
                           peers.ts (projects and chats of the other computers, shown and controlled here)
src/main/permissions/      Permissions per project (rules.ts matching, store.ts, harness-args.ts mapping to the CLIs), ipc.ts (phase 2)
src/main/quota/            Quotas from stream events and CLI files (read-only), Ollama detection
src/main/simulator/        Simulator sim_*: service (devices per thread, permission), iPhone and Android driver, picture stream
src/main/browser/          Browser tools browser_*: built-in window (window.ts) or Chrome via CDP (chrome-driver.ts),
                           dispatched by router.ts; website permissions, activity cards, overlay for watching (overlay.ts)
src/main/accessibility/    App control via accessibility APIs (MCP app_*, permission card per app, Swift helper with JXA fallback;
                           never requests the permission itself; Alraune itself, terminals and security apps are blocked)
src/main/locations/        Docker and SSH locations (detection, folders, containers, remote start with MCP tunnel);
                           the check script cleans up old run folders (STALE_RUN_SWEEP), orphaned containers only after confirmation
src/main/net/online.ts     Network status only from the operating system (net.isOnline) for messages; never blocks anything
src/main/dictation/        Dictation via the native Swift helper (native/dictation, on-device speech recognition only),
                           or its recording plus a downloaded local model in an own process (worker.ts, model.ts),
                           one process per source (Mac, desk buddy), ends on stop, window close/reload, app quit or after 10 min
src/main/github/           GitHub via the user's gh CLI: status, repos (read-only), clone as project, add repo as remote
                           (origin, or "github" next to a foreign origin, with a check for shared history); never signs in, never pushes; pull-requests.ts: state of the
                           pull requests linked in the chat, one GraphQL request for all shown ones (every 15 s while open,
                           every 5 min once merged or closed, right away when the window gets the focus; lib/pullRequestStore.ts)
src/main/hub/              Library (artifact versions, comments), docs, scheduled tasks, connectors
                           (import from CLI configs read-only, OAuth with PKCE/loopback, tool permissions per connector,
                           scope per connector: all projects with per-project opt-out, or only selected ones, incl. "No project"),
                           connector-bridge.ts/-proxy.ts (stdio/SSE behind an HTTP endpoint, notifications via SSE
                           and a GET back channel), download.ts (export per artifact and project ZIP), design-pdf.ts (PDF, capturePng)
src/renderer/              UI
tests/                     vitest (runs under Electron's Node: `npm test`)
mobile/                    iPhone and Android app (Expo, expo-router), its own package.json, not part of the desktop build;
                           contract mobile/src/api/contract.ts, README there
```

## Question cards

`Decision.kind: 'choice'` is drawn by `components/DecisionCard.tsx` and `DecisionText.tsx`. The tool `decision_request`
(`main/mcp/decision-tool.ts`, the same for threads and the coordinator) takes `question`, `explanation` and `background`; they are
stored in `meta.ask` (`shared/decision-card.ts`). `Decision.question` and the chat message hold the whole text in plain words for the phone,
older versions, the desk buddy's checks and the history.

- With parts: question in bold, explanation calm, background behind "More". Background that mentions costs or loss is always open.
- With only one text (older cards and calls): normal type, bold only where the agent marked it.
- A recommendation that is one of the answers only sets `options[].recommended`; any other text goes to the explanation. The
  field `recommendation` stays empty, because the phone app preselects it as the answer.
- Too long: the tool returns a hint once instead of a card, the next call is always shown. Nothing is cut.

## Long thread texts in the project chat

A message shows its short version (`content`, also for the phone and older versions); the rest is in `meta.details`.

- `message_coordinator` takes `summary` (user) and `text` (coordinator). Such a note has no `meta.status`; that tells it from done and error
  notices. The coordinator always gets both (`coordinatorView`).
- Once the thread has reported a result, its earlier notes move into one line "Technical details" below it (`foldThreadNotes`,
  `shared/thread-result.ts`). They stay in the chat if marked `important`, if they ask something, or if the run failed. Display only.
- Done and error notices: rest behind "More". `foldText` keeps questions and urgent sentences visible.
- `meta.details` stays on this computer: sync only passes on the fields in `META_KEYS` (`main/sync/records.ts`), other devices and people
  get the short version.
- Codex and Gemini get `systemContext` only at the start of a session; the writing rules go along on resume as `resumeContext`.

## Permission cards

`Decision.kind: 'permission'` is drawn by `components/PermissionCard.tsx`: short question, exact target, buttons; once
answered, one line that can be opened. Whoever opens a card passes `meta.card` (`shared/permission-card.ts`: title without
a question mark, complete `target`, `note`) next to the full sentence in `question` (notifications, phone, older versions).
Denying is always the last option.

**Websites and forms of the browser tools** (`websites`, `webForms` in the global and the project permissions, each `ask` or
`allow`, default `ask`; per project `null` = like global): `effectivePermissions` resolves them, "Unrestricted" counts as
`allow` for both. `websites` covers opening and viewing, `webForms` submitting forms and filling in sign-in forms. Network
"deny" and websites the user denied in the thread take precedence. "Always allow all websites" on a card sets `websites`
globally; open cards that would no longer be asked are then answered (`recheckOpenPermissionCards`).

**Simulators** (`simulators`) work the same way, "Always allow for all projects" on a card sets the global value. A device started
outside the app is asked about every time regardless: its card has `meta.simulatorForeign` and is never answered by a change.

## Lock against mass killing (`src/main/permissions/mass-kill.ts`, `kill-guard.ts`)

On 2026-12-29 two threads ran `pkill` with options after the pattern. macOS reads those as further patterns, "0" and the user
name matched almost every process, and Alraune, all runs and many of the user's programs were gone. Since then such commands are
rejected before they run, at every permission level including "Unrestricted", for all harnesses, without a card.

- Blocked: pkill, killall, `kill` with -1, 0 or a negative number, results of pgrep/pidof/ps/lsof (without LISTEN) passed to kill
  through a pipe, `$(…)`, loop or variable, `fuser -k`, `taskkill /IM`, `Stop-Process -Name`. Also behind paths, sudo, env, `sh -c`, xargs,
  chains, heredocs, in called shell scripts and package.json scripts. `kill <pid>` stays allowed, as does the word in search texts or commit titles.
- `mass-kill.ts` only decides. `kill-guard.ts` lists the way per harness; the hooks ask `/kill-guard/<secret>` on the local MCP server
  and fall back to a text check. Remote runs use the same address through the MCP tunnel; script files are not read there.
- Not covered: signals sent by other languages through variables or libraries, compiled programs, commands assembled at run time, input typed into a
  shell that is already running, Makefiles, workspace filters of package managers, quitting apps via AppleScript. The substitutes in the
  PATH do not work in login shells on macOS (`zsh -lc`, `make` from there). `pkill -P <pid>` is blocked too, since `-P 1` hits everything. Gemini only recognizes direct forms (policy file) plus the substitutes in
  the PATH; on Windows the hooks need a POSIX shell. OpenCode does not run remotely, Grok has only its deny rules there.
- Tests never send real signals: strings are checked, and the only `pkill` that runs is Alraune's substitute.

## Protection against overload (`src/main/load/`)

Parallel builds of several threads can use up the memory of a Mac until it stops reacting. The protection holds for the whole
computer, across projects, without any setting. Alraune never ends or freezes a process for it.

- `pressure.ts` measures: memory pressure and available memory as macOS reports them, otherwise free memory, plus the load per core.
  States `ok`, `tight`, `critical`; leaving a state needs clearly better values. If nothing can be read, nothing is held back.
- `admission.ts` is asked before a local thread starts its harness (`launch` in `threads/manager.ts`, the only way to start one). `ok`: at
  once. `tight`: two threads work at a time, `critical`: one; the others are `queued` with the reason as step and start in order, at
  least 15 s apart. Threads waiting for the user do not count. A waiting thread is already a run without a harness, so stop,
  messages, quit and crash need no extra case. Threads that continue by themselves after a restart are staggered even with room.
- `heavy-commands.ts` covers threads that already work: the hook of the kill guard (Claude Code, Codex, Grok, OpenCode) also asks for
  a place before a known build or test command. Without one the server answers "wait" and the hook asks again every 2 s, before the
  command has started. After 9 minutes the agent is told to go on with something else and try again later.
- `run-limits.ts`: every local run inherits `GOMAXPROCS` (half of the cores, less with little memory; also the default of `go build -p`)
  and a lower priority. An existing `GOMAXPROCS` wins, `GOFLAGS` is never touched.
- Not covered: builds inside scripts the pattern does not know, a build that grows after its start, Gemini for running threads (no
  hook), the user's own programs, several Alraune instances at once, and containers or remote machines.
- Test without load: `tests/load-protection.test.ts`; in a test instance `LEITSTAND_FAKE_LOAD` names a file with made-up values (`scripts/check-load.cjs`).

## Rules

- Language: identifiers (files, variables, functions, types) in **English**. UI texts are translated: **English** is the
  default, German is available (Settings → General). Docs, comments and logs: English for new work (older code may still
  contain German comments).
- **No git commit, no push.** No `npm install` (dependencies are installed; if something is really missing: mention it in the report).
  Install nothing globally, do not sign in to CLIs, do not change Tailscale settings.
- Only touch your own files. Shared files (`src/shared/*`, `src/main/db/*`, `src/main/services/*`,
  `src/main/index.ts`) **only additively** and **only with the Edit tool** (never rewrite a whole file) – others are working in them at the same time.
  Schema changes of an area go in as a **new entry at the end** of its file `src/main/db/migrations/<area>.ts`
  (`{ name, sql }`, name unique and permanent; recorded in the `applied_migrations` table). Do not extend `schema.ts` anymore.
- **New tables and device handoff:** every table must either be exported in `handoff/types.ts` or be on the
  exclusion list with a reason – otherwise a test fails. If an older target can no longer fully store the new state,
  increase `HANDOFF_PROTOCOL`: the source then aborts before pausing ("has an older version"), and the target rejects
  offers with unknown tables/fields (`schemaGaps`) instead of silently discarding them. Before receiving, the target checks
  free space (staging + import + 256 MB reserve; `LEITSTAND_HANDOFF_FREE_BYTES` simulates a full disk).
- Contract files (`threads/manager.ts`, `routing/service.ts`, `handoff/service.ts`, `mcp/endpoint.ts`): keep signatures stable,
  only the owner fills in the bodies.
- Starting a background service: call `registerStarter('name', fn)` from `services/startup.ts` in your own file and add an
  `import './…'` line to `services/starters.ts` (Edit, additive).
- **Claude allowlists (Marcel's decision, 2026-12-16):** `permissions.allow` from `~/.claude/settings.json` and from the project's
  `.claude/settings.json`/`settings.local.json` deliberately keep applying in Alraune threads (commands allowed there
  run without an Alraune card), so that hooks, plugins and skills stay active. Do not set `--setting-sources`;
  the permissions overview lists the gap under "not enforced".
- Live updates to the UI only via `emitUi(...)` with the `UiEvent` types; the UI then reloads via IPC.
  Exception: states of a single window (`window.fullscreen`, `nav.step` from swipe gestures/mouse buttons) are sent by
  `createWindow` in `src/main/index.ts` only to that window.
- Never put secrets in logs. Connector credentials only encrypted (safeStorage) in the DB, passed to harnesses only via
  0600 files or filtered environment variables, never in arguments (process list).
  Limit (verified live): processes of the same user can read a process's start environment via `ps -E` and any
  0600 file – including the harness's own shell commands. This applies to the server password of `opencode serve` (only possible
  via the environment; a plugin only removes it from the inherited environment) and to the `{file:}` secrets; both are listed
  in the permissions overview under "not enforced".
- Checks: `npm run typecheck` (may also show errors of others who are currently working – only fix your own), `npm test`,
  `npx electron-vite build`.
- Second, separate app instance: `LEITSTAND_DATA_DIR=/tmp/x LEITSTAND_DEVICE_NAME=Test npm run dev`.
- Test instance that does not get in the way: additionally `LEITSTAND_TEST=1` → window title "Alraune Test", windows without activation
  (`showInactive`), no Dock icon on macOS (`accessory`), no system notifications, browser windows not brought to the front.
  In Playwright set the window size via `setContentSize`, not via `setViewportSize` (otherwise an unpainted strip remains at the bottom).
- Rename check helper: `LEITSTAND_PRINT_PATHS=1 Alraune.app/Contents/MacOS/Alraune` prints the internal name, `userData` and
  data folder and exits immediately without opening anything (packaged: `leitstand` under Application Support, Electron name
  `leitstand` – the keychain entry "leitstand Safe Storage" depends on it).
- Order and status rules of the sidebar, projects page and thread groups are in `src/shared/sidebar-order.ts` (no imports); the phone app has an
  exact copy (`mobile/src/lib/sidebarOrder.ts`, compared by `tests/mobile-sidebar.test.ts`). Change both together.
- Status dots in the sidebar (`lib/statusDots.ts`, `lib/seen.ts`), same meaning for projects and chats: amber = needs you, gray and pulsing = working
  (gray without pulsing = running on another device), blue = finished with something unread. Working comes before unread. Threads become read
  while open in the focused window; opening a project clears its dot (`projectSeen`), its threads stay marked in the list.
- Lists by last activity (`lib/stableOrder.ts`: recent items, chats, projects with a task, the other computers' projects, Threads tab, Projects page, Chats page): entries working at the same time
  keep their order among themselves, otherwise they would swap places with every message; nothing moves under the mouse.
- Pinned projects and artifacts are sorted by dragging them in the sidebar (`lib/dragSort.ts`, each kind among its own). The project order
  (`projectOrder`) stays on this device and also sets ⌘1–⌘9; artifacts keep theirs in the time of their pin, which syncs.
  Project menu → "Reorder" does the same without dragging. Check run: `scripts/check-drag-sort.cjs`.
- Chats without a project: the sidebar shows the latest ten, "Show all" below them (only if there are more) opens the Chats page
  (`views/ChatsView.tsx`) with every chat, the other computers' included, and a title search. Both read `useLooseChats`.
  Check run: `scripts/check-all-chats.cjs`.
- Default folder for projects (Settings → General, `projects/default-dir.ts`, setting `projects.defaultDir`): per device, never handed off,
  not changeable from the phone. If set, a project that is new on this device lands in `<folder>/<name>` on device handoff (`planImport`,
  `TargetRoots.projectsDir`; the receiving device decides, so older senders work too), clones and folder pickers start there. Without it, or
  while the folder is missing, a handed-off project keeps its place relative to the home folder. Known projects always keep their path.
- Font sizes (Settings → General, `lib/fontSize.ts`): text (messages, input field, documents) and sidebar, stored per
  device. They set `--read-scale` and `--side-scale` on `<html>`. Write text there as `read-[15px]` or `side-[14px]`
  instead of `text-[15px]`, with the px value at the default setting; `.md` follows on its own. Everything else stays fixed.

- Thread status after a run: `review` only if the thread has its own branch with changes to apply, otherwise `done` (chats,
  threads directly in the project folder, nothing changed). Only `needs_you` counts as "waiting for you", also in the iPhone app.
  Only then is the title in lists bold; something unread just gets the blue dot.

## Internal events

Within the main process via `internal` from `src/main/bus.ts` (EventEmitter, not sent to the UI).

| Event | Sender | Receiver | Payload |
|---|---|---|---|
| `thread.finished` | Thread manager, when a run ends (status `review`, `done`, `failed`, `stopped`, `needs_you` due to a question) | Coordinator: the result goes into the context as a hint on the next coordinator turn; `coordinator/auto-reply.ts` bundles `review`/`done`/`failed`/`needs_you` for its own follow-up (not `stopped`; only with `origin: 'coordinator'`) | `{ projectId, threadId, status, summary?, origin? }` – `summary` = the harness's last reply (shortened is fine); `origin` = who triggered the run (`threadRunOrigin`) |

Sending: `internal.emit('thread.finished', { projectId, threadId, status, summary })`.

## Review and apply (src/main/review/)

- `git.ts`: git only via `execFile` with an argument list. `diff.ts`: the thread's working folder is determined from the DB and verified
  (worktree under `<dataDir>/worktrees/<projectId>/<threadId>`, same repo, branch `leitstand/*`); the base is
  `merge-base(HEAD of the project folder, thread branch)`; uncommitted changes via a temporary index, the real one stays untouched.
  If the folder is behind its remote branch, `baseline` leaves out foreign commits the thread started from, keeps the thread's own
  pushed ones visible until the folder has them, and applying builds on the remote state (still a fast-forward for the folder).
- `merge.ts`: preview via `merge-tree --write-tree` without touching the project folder; apply via `commit-tree` +
  `merge --ff-only` (squash or merge), never force, never push; blocked while the thread is running, on conflict, detached HEAD or
  when an open (changed, staged or untracked) file in the project folder is one the merge would write (`overlappingPaths`);
  other open files do not matter and stay as they are. Open worktree changes are first recorded as a commit on the
  thread branch (`--no-verify`, without hooks). A run waiting on a card counts as running. Discard: close the terminal, only remove the worktree if git knows it as a
  linked worktree, only delete its own `leitstand/*` branch.
- Project folder stays up to date (`projects/folder-sync.ts`, not over SSH; what follows about released threads: local projects only): quiet fetch of only the upstream of the checked-out
  branch (at most once a minute, waits 10 s at most, no credential prompts) when a project is opened, on return to the window
  (`FolderBehindBanner.tsx`), before a thread starts (waits 3 s at most) and after a run; then `merge --ff-only` without hooks, autostash
  or overwriting ignored files. Only if the folder has no uncommitted changes and no commits of its own, no thread works directly in it
  and no merge/rebase is open, and never while a device handoff moves the project (`holdFolder`); otherwise nothing changes and the project shows how far it is behind and why, with a button if uncommitted
  files are not affected. `withFolderLock` keeps this and applying a thread apart. New worktrees start from the folder's HEAD, or
  from the upstream if the folder only lacks commits and could not follow.
- Released changes reach the folder (`arrived.ts`): after a tool step with `git push`/`gh pr merge` and at the end of a run the folder follows
  without the minimum interval. Arrived: `thread.merged` with mode `push`, thread done. Blocked: the reason in thread and project
  chat, the thread stays in review. A pull request counts only once it is merged (state change seen by `github.pullRequests`, or any
  later fetch). After applying, `takeOverApplied` brings the applied commit into the thread's branch before it runs again or its
  terminal opens, so pushing from there does not drift apart from the folder.
- Work folder missing when a run starts (cleaned up outside the app): `restoreWorkdir` (`threads/worktree.ts`) creates it
  again at the same path from the thread's branch and says so in the thread. If that fails, the thread fails with the
  reason; it never moves to the project folder silently.
- `gh.ts`: PR only when `gh auth status` is ok and there is a GitHub remote, only on click; only pushes `refs/heads/<leitstand-branch>`
  (the repo's pre-push hooks deliberately run; timeout 5 min).
  Alraune never signs in to gh itself.
- `costs.ts`: only reported tokens/costs from `thread.run` events, otherwise "unknown".
- Events in `events` (and as a status line in the project chat): `thread.merged`, `thread.discarded`, `thread.pr`.
- SSH projects: the same steps run on the target via `remote-git.ts` (`GitHost`: locally `execFile`, on the target
  `runRemoteScript` from `locations/remote.ts`, all arguments quoted). The thread worktree on the target is only
  `<repo>.leitstand-worktrees/<threadId>` with the same common-dir and its own branch, never the project folder.
  PR over SSH is disabled (`gh.ts` reports `unsupported`, `createPr` aborts on `wd.remote`). Docker: disabled.

## Harness status on the target and notice after restart

- `locations/remote-harness.ts`: when "checking" an SSH location, only read-only `--version` and login status of the CLIs on the target
  (Codex: `login status` plus `auth_mode`/`last_refresh` from `auth.json`, never tokens; older than 30 days counts as
  "probably expired"). Stored in `location_checks`; routing (`routing/availability.ts`) and harness selection in the
  thread avoid harnesses that are not usable on the target. Without a check, everything stays selectable.
- `threads/interrupted.ts`: on quit, `rememberRunningAtQuit` records running threads; on start, `collectInterruptedAtStartup` collects
  them plus the crash leftovers, and `autoResumeInterrupted` continues them one after another. What must not continue by itself stays as a
  notice with a button in the sidebar (Mac and phone app); threads that are resumed, viewed individually or paused for device handoff drop out.
- `threads/run-record.ts`: every run (threads and coordinator) is recorded in the settings with app pid, harness pid and process start time
  while it lasts. After a crash the old harness process may still work: it is ended only if pid **and** start time match and its app is gone,
  and nothing continues by itself before that is certain (SSH, Docker, Windows, crash before the pid was known: not certain → button only,
  for the coordinator a request to write again). Entries carry the data folder, so a copied
  database never continues or ends anything. Loop protection: at most 2 automatic continuations after crashes per hour and thread.
- Ended from outside: SIGTERM/SIGINT/SIGHUP or the exit codes 129/130/143 not caused by `stop()` arrive as `exit` with `killed`
  (`harness/util.ts` `endedBySignal`; Codex exits with 1 without a word, see `looksKilled`). The thread becomes `stopped` with a plain
  sentence instead of `failed`, and continues by itself only if the app also ends within 5 minutes. Any other exit stays an error.
- `threads/interruption.ts`: open questions, undelivered messages and a possibly lost last message go along with the next run.
  Coordinator turns: unanswered user messages are in `coordinator.openTurn.<project>` and are repeated at most twice; a turn
  ended from outside while the app goes on is tried once more right away.
- `threads/reconnect.ts`: threads that lose the internet (lid closed, Wi-Fi gone) do not fail. `runOnce` recognises the lost
  connection (offline according to the system, a connection error of the CLI, or an abort after sleep), sets the thread to `queued` with the
  step "No internet – continues by itself" and resumes the session once `net.isOnline()` is true again. If the network is there but
  the provider stays unreachable, there are 10 attempts with growing pauses, then the thread fails as usual. `powerMonitor`
  (`threads/startup.ts`) reports sleep and wake-up: a run without a sign of life 3 minutes after waking up, with no open tool step,
  is ended and continued. The waiting list lives in memory only; after an app restart these threads continue as described above.
- Long lists (thread transcript, project chat) use `components/VirtualList.tsx` (`@tanstack/react-virtual`);
  state that has to survive unmounting (expanded tool groups, free text in cards) lives outside the row.
  The list compensates height changes above the viewport itself, so the scroll container needs `overflow-anchor: none`
  (part of `scrollProps` from `lib/stickToBottom.ts`); otherwise the browser corrects a second time and the view jumps.

## Grok adapter (src/main/harness/grok.ts)

Source: official Grok Build docs (docs.grok.com/build/cli/headless-scripting; github.com/xai-org/grok-build,
`crates/codegen/xai-grok-pager/docs/user-guide/` 02, 05, 07, 14, 22; Apache-2.0). Arguments checked against `grok --help`
1.0.100 (the unlisted `--no-auto-update` is accepted too); a real run is pending (costs
quota), otherwise verified against a fake CLI (tests/harness-grok.test.ts).

- Invocation: `grok --single=<task> --output-format streaming-json --cwd <path> --no-auto-update` (plus
  `GROK_DISABLE_AUTOUPDATER=1`), `-m`, `--reasoning-effort`, context as `--rules=…`. New runs get their own
  `--session-id` (UUID) so the session can be resumed even after an abort; follow-up runs use `--resume <id>`.
- Events: `text` (chunks), `tool_call`/`tool_call_update` (file changes from `locations` for kind edit/delete/move),
  `plan` → checklist, `end` → result with cost/tokens, `error`. Unknown types are ignored.
- Permissions: headless Grok cannot ask → `--permission-mode dontAsk`, writing in the working folder and in allowed
  folders via `--allow Edit/Write(…/**)`, execution-relevant files via `--deny`, safe patterns as
  `--allow "Bash(<prefix> *)"`, "always ask" and "denied" as `--deny`. No `--trust`: project configuration
  (`.grok/config.toml` with MCP servers, hooks) therefore does not become active unasked.
- Assumptions: (1) login detection = `$GROK_HOME/auth.json` exists or `XAI_API_KEY` is set (no status command;
  the content is never read). (2) The limit format is undocumented: error texts with rate limit/quota/429 count as a limit.
  (3) `dontAsk` and the Edit/Write patterns as documented.
- MCP: the Leitstand MCP comes as a plugin for this process only: `--plugin-dir <tmp>/leitstand-grok-*/leitstand` with
  `.claude-plugin/plugin.json` and `.mcp.json` (http, bearer header; folder 0700, file 0600, deleted after the run).
  According to the CLI help, `--plugin-dir` is "always trusted" (MCP starts without asking); that Grok recognizes the format is shown by
  `grok inspect` (1.0.100). Tool names in Grok: `leitstand__<tool>`, allowed via `--allow MCPTool(leitstand__*)`.
  Local only: `planRemoteRun` only transfers individual files to the SSH/Docker target, not a plugin folder – there Grok
  has no Leitstand tools (yet). Grok has no MCP timeout of its own like Claude Code (`MCP_TOOL_TIMEOUT`); whether a long
  open decision aborts will only show in a real run. The adapter still does not attach connectors;
  connector import reads `~/.grok/config.toml` read-only. The user's own MCP servers: see below.
- Locations: SSH yes (status on the target read-only: version, existence of auth.json); Docker without a mounted login.
- Incognito chat (`isolatedHome` → `grokIsolationEnv`): coordinator arguments alone do not stop Grok from starting MCP servers and
  hooks and reading skills and rules from `~/.grok`, `~/.claude`, `~/.cursor` and `~/.agents`. The run therefore gets its own `HOME` and
  `GROK_HOME` in `<chat folder>/.leitstand-home`; `GROK_AUTH_PATH` points to the real `auth.json` (token refreshes are written there, no
  copy), `GROK_MANAGED_MCP*=false` turns off the connectors of the xAI account (xAI enables them from the server), plus `--no-memory`,
  `--no-subagents`, `--tools` (read and web only; Grok keeps `search_tool`/`use_tool` for MCP, without a server here) and telemetry off. "Not loaded" does not mean "not readable": the read tool is
  not limited to the folder. Policies of an organization (`/etc/grok`, MDM) still apply. Checked with 1.0.100 without a model;
  repeat after Grok updates: `ALRAUNE_TEST_GROK=1 npm test -- tests/grok-isolation-real.test.ts`.

## Several accounts per harness (`src/main/harness/accounts.ts`)

Claude Code and Codex can have several logins. Alraune stores only a name and a folder per account; the login stays with the
CLI. Alraune never signs in itself and never reads or stores a token.

- **Folder:** `~/.alraune/accounts/<harness>/<id>`, passed as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. Never move it: the keychain
  entries of both CLIs depend on the path. The main account runs exactly as before, without these variables.
- **Where the login is:** Claude Code uses the macOS keychain on its own. Codex gets `cli_auth_credentials_store="keyring"` on
  macOS and `"auto"` elsewhere – the same value for login, status and runs. Login variables of the shell (`ANTHROPIC_API_KEY`,
  `CODEX_API_KEY` …) are removed for additional accounts, otherwise they would win over the login.
- **Shared by links:** settings, skills, plugins, instructions and sessions lead to the main folder (list `SHARED`), checked before
  every run. A real file in place of a link is never replaced; the settings show it as "Has its own settings". `.claude.json`
  holds the login state and stays separate, so threads get the MCP servers from it with the run (`claudeMainMcpServers`).
- **Which account applies** (`resolveAccount`): fixed in the project, then the account the user chose in the thread
  (`threads.account.<id>`), then the current default. A run is no choice: `noteThreadRun` only records its account
  (`threads.lastAccount.<id>`), so threads without a choice follow a new default from their next run on. A run in progress keeps
  its account, and the thread shows that one until it ends. Older versions pinned every thread at its first run; the migration
  `accounts-1-only-chosen-threads` keeps only entries with a trace of a choice. The coordinator follows project and default;
  its picker changes the project's fixed account (`accounts.setProject`), from the next message on.
  SSH and Docker use the login of the target.
- **Switching in a thread** applies from the next message and continues the same session. During a run the message is not fed
  into the process; the run is interrupted after the tool step. If the session cannot be continued under the other account, a
  new one starts once with a summary.
- **Limits and levels per account:** key `accountKey()` (main account = plain harness ID), field `account` in the events
  `harness.limit`, `harness.limit_cleared`, `harness.usage` and `thread.run`. Codex levels come from the shared session logs;
  `noteCodexSession` remembers which account ran a session last.
- **No cycling through accounts:** if the default (or the choice) changed while a run was going and that run hits its limit,
  the thread continues with the account that applies now (`planAccountFallback`), provided it is signed in and not limited.
  Otherwise the automatic fallback goes to other harnesses, and the thread offers "Continue with …" buttons.
- **Checks:** `tests/harness-accounts.test.ts` and `scripts/check-accounts.cjs` (fake CLI). Continuing a session from another
  folder was checked with claude 2.1.355 and codex 0.179.0 against a local stand-in for the API. Not yet checked: two real
  logins and the keychain entries.

## Messages during a run (src/main/threads/manager.ts `sendToThread`)

When the user writes to a running thread, the message is delivered as early as the harness cleanly allows.
Each adapter class declares this with `midRunInput` (`src/main/harness/types.ts`); the state is stored on the user message
in `meta.delivery` (`src/shared/delivery.ts`) and appears quietly below it (`components/DeliveryNote.tsx`):
"Arrives after the current step" / "Arrives after the run ends" → "Delivered", on stop "Not delivered – run stopped".

| Harness | Path | How | Status |
|---|---|---|---|
| Claude Code | `stream` | Thread runs always with `--input-format stream-json --replay-user-messages` (also SSH/Docker: stdin stays open after the boot preamble). The task and messages are stream-json lines with their own `uuid`; `run.inject()` writes another line. According to the Agent SDK docs, Claude reads them after the running tool calls and answers both in one reply; if the turn ends before that, a new turn begins in the same process. "Delivered" as soon as the CLI echoes the line back (`isReplay`) or the `result` lists it in `user_message_uuids`. On the first `result` the adapter closes stdin: the CLI still processes what was written and ends; later messages go into a new run with `--resume` as before. The manager delivers unacknowledged lines at the end with a new run; if the CLI never acknowledged (older version) and ended cleanly, they count as read. Cost: `total_cost_usd` is a running total in the input stream – from the second turn in the same process only the increment is reported. Permissions (`--permission-prompt-tool`), session ID, stop (SIGINT…) and prewarming unchanged. Coordinator runs unchanged (text input or prewarmed with one line). | test only (fake harness), not verified live |
| OpenCode | `after_step` | After the tool step, when no step is open anymore and the session is known: `POST /session/:id/abort` (official abort, finished tool parts are already stored by OpenCode), then a new run with the session and all waiting messages (in order, as one task). Remaining risk: if the model starts the next step exactly between the tool result and the abort, the abort cancels it (a window of milliseconds). `prompt_async` during a turn is not used – whether OpenCode queues or drops it is unverified. | test only (mock + fake harness scene "steps"), not verified live |
| Codex | `after_step` | `codex exec` reads the task once from stdin; no input stream. Since 2026-12-21 like OpenCode: after the tool step (no step open, session known) `run.stop()` (SIGINT); `codex exec` answers SIGINT/SIGTERM with `turn/interrupt` like Esc in the TUI, finished steps stay in the session (source: codex-rs/exec/src/lib.rs, December 2026). Then `codex exec resume` with the waiting messages. Web search (`web_search`) reports an empty `tool_result` on completion so the step does not stay open. | test only (fake harness/mock), not verified live |
| Gemini CLI | `end` | `-p` is one-shot (help: "non-interactive"), no input stream; behavior of session recording on SIGINT unknown → at the end, then `--resume`. | as before |
| Grok | `end` | According to its help, `--single` is "single-turn", no input stream; abort behavior undocumented → at the end, then `--resume`. | as before |

**Claude Code after the result:** after the `result` the adapter closes stdin, but the process may still wind down
(or compute another turn for lines already written). Until 2026-12-21 a message during this time waited for the process to end with
"Arrives after the run ends". Now the manager records the end of the turn (`ActiveRun.turnEnded`,
reset on `text`/`tool_use` of a new turn): if a message arrives afterwards, the run is ended immediately and continued with
`--resume` and the message (display "after the step"). If another turn is currently running in the same process,
it waits for that turn's `result` and then goes in immediately as well.

Flow in the manager: with `after_step`, `runOnce` only interrupts after a `tool_result` when no tool calls
are open anymore (checklist calls without a result don't count), no card is open and the session is known;
CLI error messages after the intended abort don't count. Several waiting messages go into one run together
(separated by a blank line, order preserved). Stop visibly discards what is waiting ("not delivered").
Display with `after_step` (OpenCode): "Arrives after the current step" only if a tool step is open at the time of writing
(then a step end is guaranteed to follow, after which it interrupts). Otherwise honestly "Arrives after the run ends";
if a tool step does begin afterwards, the display switches to "after the step" (`runOnce`, `tool_use`).
The same display also appears under coordinator messages (`thread_message` during a run, `FromCoordinator.tsx`);
`thread_message` answers the coordinator, depending on the state, "delivered" / "arrives after the current step" / "arrives
after the run ends" (`sendToThread` returns `{ delivery }`).

**Fallback for older Claude CLIs** (e.g. over SSH/Docker, that don't know `--replay-user-messages`/`--input-format stream-json`):
if the thread run ends without any output with code ≠ 0 and stderr mentions "unknown option"/"unrecognized option" for
one of these two options (`isUnknownStreamOptionError`), the adapter swallows the attempt's errors and exit and
restarts **once** without an input stream – as before the input stream existed: task as text via stdin, stdin closed afterwards, no
`run.inject`. The location (location without working folder plus CLI path) is remembered until the app restarts
(`ClaudeCodeAdapter.isLegacyCli`); further runs there start without it right away, and thread runs are not prewarmed there.
Messages during such a run show "Arrives after the run ends" (the manager also sets this for messages already
waiting if the started run has no `inject`). Other errors (e.g. an unknown `--effort`) do not
trigger a fallback. Fake harness: `FAKE_HARNESS_OLD_CLI=1` rejects `--replay-user-messages` with
"error: unknown option '--replay-user-messages'" (code 1).

Fake harness: `scripts/fake-harness/claude` understands the input stream (replay, `user_message_uuids`; scene
`FAKE_HARNESS_SCENARIO=steps` with `FAKE_HARNESS_STEPS`, `FAKE_HARNESS_STEP_MS`, `FAKE_HARNESS_ANSWER_MS`;
`FAKE_HARNESS_NO_ACK=1` simulates a CLI without acknowledgments). `scripts/fake-harness/opencode` has the same scene with abort.

## The user's own MCP servers in harness runs

Principle: in normal runs (threads), Alraune's server injection (Leitstand MCP, connectors) is **added**; the
MCP servers the user set up in their CLI stay active. No foreign `HOME`/`XDG_*`/`*_HOME`,
no replaced configuration file, no `--strict-mcp-config`/`--no-mcp`. Only the coordinator gets exclusively
its own servers (Claude `--strict-mcp-config`, Codex `codexUserMcpOffArgs`, Gemini `--allowed-mcp-server-names`,
OpenCode via `OPENCODE_COORDINATOR_PERMISSION`, Grok via `dontAsk` without allowlisting).

| Harness | How Alraune injects | Why the user's servers stay |
|---|---|---|
| Claude Code | `--mcp-config <tmp>` (without `--strict-mcp-config`) | Claude merges `--mcp-config` with `~/.claude.json`/`.mcp.json` |
| Codex | `-c mcp_servers.<name>.…` | Only overrides these keys, `config.toml` stays. Codex merges entries of the same name key by key (command + url aborts the start), so a connector whose name is taken in the user's or project's Codex configuration runs as `<name>-leitstand` and the user's entry is off for the run (`harness/codex-mcp-names.ts`). Via Docker/SSH the configuration is unknown: connectors always get the suffix, a server of the same name there stays active, and only Alraune's own server keeps the name `leitstand` there (locally it moves to `alraune` if taken). Permissions, cards and history keep the connector name |
| Gemini CLI | its own system settings file via `GEMINI_CLI_SYSTEM_SETTINGS_PATH` | `mcpServers` is `shallow_merge` across system defaults < user < workspace < system (read from bundle 0.74.1). Until December 2026 the adapter additionally set `--allowed-mcp-server-names <only ours>` – that hid user and extension servers and bypassed `mcp.excluded`. Now: no allowlist; fully blocked connectors/servers (`mcp__<name>` denied) go into `mcp.excluded`. The previous system settings file is merged into ours (our servers win on equal names), `GEMINI_CLI_SYSTEM_DEFAULTS_PATH` keeps pointing to the old `system-defaults.json` |
| OpenCode | `OPENCODE_CONFIG_CONTENT` | Merged as the last layer over global (`$XDG_CONFIG_HOME/opencode`), `OPENCODE_CONFIG` and project (read from binary 1.19.6); Alraune only sets its own `mcp` keys |
| Grok Build | `--plugin-dir <tmp>/…/leitstand` | `~/.grok/config.toml` (`GROK_HOME`) stays; the plugin is added. In `dontAsk` mode, tools of the user's own servers only run with "always allow" in the project permissions (becomes `--allow MCPTool(<server>__…)`) or an allowlist entry in the user's own Grok configuration. The project's `.grok/config.toml` stays off without `--trust` |

Settings → Harnesses shows each harness's own MCP servers (name, kind stdio/http/sse, location in the tooltip,
disabled ones struck through) via `harness.userMcp` → `listHarnessUserMcp` (`hub/connector-import.ts`, the same
readers as the connector import). Commands, URLs, headers and environment never leave the main process; broken files
appear as "Configuration not readable: <path>: syntax error in line …" without content. Not shown: Gemini
extensions and Gemini system settings (but they do run).

Dry run: `scripts/fake-harness/{gemini,opencode,grok}` replicate the loading order of the real CLIs
(`mcp-view.cjs`) and answer with the servers the CLI would load with exactly these arguments, this environment and these
files; `FAKE_HARNESS_DUMP_DIR` saves the report as JSON. `tests/harness-user-mcp.test.ts` runs the
real adapters against a test HOME with it.

## Artifacts independent of harness and account

Artifacts belong to the project in Alraune (`<dataDir>/artifacts/<project>/<artifact>/v<n>/`, tables `artifacts` +
`hub_artifact_*`), not to a harness or a vendor account. Versions are immutable: new content and
restoring create a new version – unless the content equals the current state (then nothing happens). Viewing never creates
anything. Each version carries its author (`author`: "You", harness name or "Coordinator"); an older target without this
column rejects the bundle during device handoff via `schemaGaps` (deliberately without a new protocol version). Device handoff carries files and tables along (handoff/bundle.ts).

- **Tools for all harnesses** (Leitstand MCP; the coordinator only reads, exports and shows files): `artifact_publish` (new), `artifact_list`,
  `artifact_read` (HTML or Markdown source, 1 MB), `artifact_update` (new version), `artifact_export` (file in
  `<project folder>/Exporte/`: html, zip, pdf, png, md, original – the same formats as "Download", src/main/hub/download.ts). Scope: only artifacts of the own project,
  plus those you shared individually that are shown there (SHARING.md). If a thread
  already has a page or a design, `artifact_publish` and `design_create` refuse another one (pointing to `artifact_update` or
  the board tools) unless `new_artifact` or `new_design: true` is set.
- **Tools loaded upfront:** by default Claude Code puts MCP tools behind tool search (ToolSearch). The
  core tools in `MCP_UPFRONT_TOOLS` (src/main/mcp/endpoint.ts: checklist, question, create artifact/design, whiteboard,
  result_attach, the coordinator's thread tools) therefore carry `_meta["anthropic/alwaysLoad"] = true`
  (`newLeitstandMcpServer` in server.ts); otherwise an agent builds drafts as loose HTML files. Browser, app and
  other tools stay behind search so the context stays small.
- **Self-contained HTML:** artifacts and boards run without access to the working folder. When saving via the tools
  (artifact_publish/update, design_create/add_board/set_board), `src/main/mcp/inline-assets.ts` inlines local references:
  `<link rel=stylesheet>` → `<style>`, `<script src>` → content, images/fonts (also `url()` in CSS) → data: URL. Paths
  relative to the working copy or project folder, or absolute; only asset extensions, no hidden paths, ≤ 5 MB per file,
  ≤ 20 MB per document. References that cannot be resolved stay as they are and are reported as "Warning" in the tool response.
- **Result files after artifacts:** if a run created or changed an artifact or design
  (`threads/artifact-activity.ts`), it shows no automatically found result files – only what the harness attaches with
  `result_attach`. Otherwise intermediate states (HTML drafts, check screenshots) would flood the chat as tiles.
- **Images and videos directly in the chat:** what a harness attaches with `result_attach` is shown large (`LargeMedia` in
  `components/ResultFiles.tsx`), videos with a player, in the thread and – for images and videos – as a second message in the
  project chat (`meta.threadId`). The coordinator has the same tool for files of the project folder. Images and videos are
  copied to `<dataDir>/attachments/<project>/` (`keepMedia`, `source` = original path): the worktree disappears when the changes are
  applied. They may also come from the system's temp folder; everything else stays a reference and must be in the project, on the Desktop or in Downloads.
  The player streams from `leitstand-attachment://media/…` with ranges (`threads/media.ts`), the iPhone app from
  `/leitstand/media/<token>/…` on the peer server; there the phone also fetches originals of images to save or share them. Formats Chromium cannot play fall back to the tile.
- **Result files after builds:** the folder comparison skips what only build tools write (`isBuildOutput` in
  `shared/result-files.ts`: Xcode intermediates, bundles, `build/intermediates`, `build/generated`). In `build`, `dist` and
  `target` it still shows pictures, PDFs, archives, app packages and the like. Files the harness wrote or attached itself do not
  go through this filter. `Pods`, `node_modules` and caches (`SKIP_DIRS`) never count.
- **Editing a page or board in place:** "Edit" on a page (`DesignViewer`, `editPage`) opens the same editor as the canvas
  (`BoardEditor` with `page`): the page keeps its width and scroll position, one click on a text types. On the canvas and on slides a
  double-click types right away. The script in `main/hub/design-editor.ts` changes the visible page and a copy of the source; only the
  copy is saved, so nothing a page script adds at runtime ends up in the HTML. A text with bold words and links counts as one text;
  loose text next to an icon gets its own `span`. Text that a page script inserts is changed in the script itself if it occurs there
  exactly once as a whole string or between two tags; otherwise the editor offers the chat. `FormatBar.tsx` floats at the element and
  belongs to the UI, not to the page. Replaced pictures are scaled down and stored as `data:` addresses. Live pages (`alraune.json`)
  have no "Edit": converting them into a design would cut their connection to the data.
  Check run: `scripts/check-page-edit.cjs`.
- **Whiteboards** are designs without boards in `whiteboard` mode: all content is native elements in the manifest (notes with
  a color from `NOTE_COLORS`, texts, shapes, areas `frame`, connectors `connector` with `from`/`to`). Tools
  `whiteboard_create`/`whiteboard_read`/`whiteboard_edit`; layout and validation purely in `src/shared/whiteboard*.ts`
  (including the static SVG overview as index.html). An HTML draft can be converted in the UI
  (`lib/htmlToWhiteboard.ts`, new version). Boards with scripts or controls are clickable during playback (`scripted`, view only).
- **Without Leitstand tools** (e.g. Grok at Docker locations; thread rules then without MCP): the harness stores files directly under
  `.leitstand/artifacts/` in the working folder; the thread shows "Save as artifact" (same file → new version,
  origin in `hub_artifact_meta.origin_url = workdir:<thread>/<path>`; never symlinks, not even as folders). On the SSH target,
  `hub/workdir-remote.ts` lists the storage via script (size, time, SHA-1; same symlink rules) and only fetches a file
  when saving it (base64, max. 20 MB). `.leitstand/` is in the repo's `info/exclude` (locally and on the SSH target, unversioned;
  set on every thread start in a Git repo), so it is never committed.
- **View:** versions (view, compare side by side, restore), comments (go to the thread or coordinator with an id and a tool hint),
  "Continue editing" with a freely selectable harness (new thread with a task that refers to
  `artifact_read`/`artifact_update`). Import from ChatGPT/Gemini/v0/file/link stays manual.

## Project icon

A project shows its own image, a symbol or its initials. The own image lies in the project folder as `.leitstand/icon.png` (not an
artifact, not in Git thanks to `info/exclude`) and moves along with the project on a device switch. The UI accepts every image
Chromium can read, scales it to a 256 × 256 px PNG (whole, transparent margins; an almost black or white transparent logo gets a contrasting background) and saves it via `projects.setIcon`
(`src/main/projects/icon.ts`: only real PNGs up to 512 KB, never through links). `projects.icons` delivers all images at once,
`lib/projectIcons.ts` shares them with every `ProjectIcon`. A symbol or explicit initials (local, prefs `projectSymbols`) take
precedence; the image stays in the project until it is removed. Check: `scripts/check-project-icon.cjs`.

## Adding a connector by pasting

"Add connector" starts with one field for a link, JSON/TOML block or command. `hub/connector-paste.ts` reads it, the preview
is `components/hub/PasteConnector.tsx`, what is started is built by `fillPaste` in `shared/connector-paste.ts` (both sides).

- **Reading starts nothing.** `connector-paste-parse.ts` extracts configurations from text and refuses shells, chained commands
  and inline code; `connector-paste-links.ts` reads GitHub (anonymously, then `gh`, then a clone), npm and PyPI. README text is
  foreign content: only configuration blocks count, never prose.
- **Confirmation:** the main process keeps the result under a token and compares the command shown in the preview with the one
  it builds itself. Keys become encrypted env vars; in arguments they are stored as `${NAME}` and filled in at start (`startArgs`).
- **Pinning** (`connector-paste-pin.ts`): npm/PyPI version, Git commit or Docker digest, stored in the setting
  `connectors.pin.<id>`. Newer versions are only offered; applying one shows the full command again.
- `scripts/check-connector-paste.cjs` pastes and starts real public examples in a throwaway instance.

## Several accounts per connector

"gmail · Privat" and "gmail · Arbeit" are two connectors (`hub_connectors`) with the same `service` and their own `account`
name (migration `hub-14-connector-accounts`, helpers in `shared/connector-accounts.ts`). Everything that hangs on a connector
stays separate: sign-in, values, scope, tool switches, permissions, selection per chat.

- **Adding** (`addConnectorAccount`, "Connect another account" or the catalog for an entry already connected): takes over address,
  OAuth client, switched-off tools, harnesses and scope, never the tokens. Without OAuth at least one value must differ.
- **Names:** the technical name (`gmail-arbeit`) stays when the account is renamed, because permissions and tool names
  (`mcp__gmail-arbeit__…`) hang on it. Account names are unique per service.
- **What the agent knows:** `connectorAccountsNote` in the system context of threads and coordinator, plus
  `[Account "Arbeit"]` in front of every tool description in the connector proxy (reaches all harnesses and resumed sessions;
  local commands on ssh/docker workplaces do not go through the proxy, there only the system context applies).
  Permission cards name the account.
- **Sign-in:** for Google and Microsoft the account chooser is requested (`prompt=select_account`); other providers may reject an
  unknown value, there the dialog says to switch accounts in the browser.
- Check run: `scripts/check-connector-accounts.cjs`.

## Setting up a connector with an agent (`src/main/hub/connector-setup*.ts`)

"Set up with agent" (catalog entries that need values, connectors in the list that are not working) starts a chat without a
project whose agent creates the key or app at the provider in the browser and enters it. The thread setting
`threads.connectorSetup.<id>` ties the chat to exactly one connector; only there do the rules (`connectorSetupRules`) and the
tools `connector_setup_status`, `connector_setup_save` and `connector_setup_sign_in` exist.

- **Browser:** chosen in the start dialog (suggestion: the user's Chrome) and valid for this chat only; "Browser for tests" stays
  as it is. "Network: deny" still forces the built-in browser.
- **Keys:** in setup chats `browser/secret-mask.ts` replaces key-like words in everything the browser tools return with
  `{{hidden-N}}`; the values stay in the main process's memory until `connector_setup_save` stores them encrypted. No
  screenshots while such a word is on the page. This is a heuristic (length, prefixes, character mix), not a guarantee, and the
  harness's own tools are not covered.
- **Limits for the agent:** a new address or command needs the user's yes on a card, and stored values are dropped when the
  server or program changes. Website and form cards apply as everywhere. Passwords are typed by the user.
- Check run: `scripts/check-connector-setup.cjs`.

## Adding a connector on the other computers too (`handoff/connector-share.ts`, `handoff/pairing.ts`, `hub/connector-outbox.ts`, `hub/connector-transfer.ts`)

Every dialog that adds a connector (catalog, paste, by hand, agent setup, another account) has the checkbox "Also add on …", on by default,
if the app was seen on another own computer (`connectors.computers`; offline ones count, after 60 days no longer). Import from CLIs and
connectors from sources stay on this computer. Only adding is passed on: no later changes, no deletions. Existing ones: next section.

- **Way:** `POST /leitstand/connectors/add` on the peer server, i.e. directly through the tailnet, never through sync. Before every send
  `routeTo` asks the local Tailscale again whether the destination is an own, connected device (same user, no tag, so no shared or foreign
  ones), and the request is bound to the own Tailscale address; the receiver checks with `whois`.
- **Pairing:** belonging to the same Tailscale account is not enough. Every installation has its own sealing and signing keys (`devices.key`, encrypted
  with the keychain; building blocks from `packages/protocol`); the public ones come with `/leitstand/hello`. They count once the user has compared the
  safety code and confirmed it on **both** computers, once per pair (the line on the connector or Settings → Devices). Until then only the hint shows and nothing
  leaves. Messages are sealed for the other computer and signed by this one. Shows a computer other keys later, it has to be paired again.
  Control through the phone and the handoff do not use the pairing yet.
- **Goes along:** headers, environment values, own OAuth client with its secret, switched-off tools, pin, scope (projects unknown there are left out,
  "only selected" never widens). Encrypted there with that computer's keychain. Keys in arguments become encrypted variables (`${CONNECTOR_ARG_1}`).
- **OAuth** (`signInOthers` in `connector-oauth.ts`): one refresh token on two computers would sign both out (rotation). So after the sign-in here a
  second, independent one opens for every other computer, with its own registered client where the provider registers clients. Both are then renewed in
  turn; only if both survive does the second one go over. If the provider only keeps the latest, this computer takes that one over. Tokens without a refresh token are copied.
  Until delivery it is stored encrypted as `tokens@<deviceId>`/`client@<deviceId>` and deleted on arrival, on removal, sign-out, a new sign-in, changed address, when the computer leaves the tailnet or on
  "Don't add". Closed, refused, not possible or the app quit meanwhile → the connector goes without, and "Sign in" shows over there (with several
  computers also for the ones after it).
- **Waiting:** the setting `connectors.outbox` only has IDs, device names and the reason; values are decrypted when sending. Tried after adding, after
  every look at the device list (60 s) and after a successful check. Held back (`heldBy`) while nobody is signed in here, while the second sign-in is
  open, or while the check fails here; "Add anyway"/"Add without signing in" skips that.
- **Older version there:** `features` in `/leitstand/hello` lacks `connectors` → only a hint, nothing is sent. `HANDOFF_PROTOCOL` stays as it is.
- **Arriving:** already there (`isSame` in `connector-match.ts`, or its noted origin) → nothing changes. Same name but another server → it gets a number. Otherwise it is on right
  away, unlike with a device handoff: the user has just confirmed it, and the same login may run code here anyway (trust model below). If
  "Control from phone and other computers" is off there, it arrives switched off and has to be released. Local ones are never started on arrival; missing
  programs and paths are named. Paths in the home folder are rewritten.
- Tests: `tests/connector-share.test.ts`; two real instances: `scripts/check-connector-share.cjs`.

### Existing connectors (`hub/connector-match.ts`, `BringConnectors.tsx`)

Right after pairing, and any time with "Compare with …" in the connector view: a list of what is missing where, one button, both ways. Only adds;
both computers keep what they have. No database migration, only settings. Everything else between devices works without pairing as before.

- **Questions** to a paired computer (`POST /leitstand/connectors/ask`, sealed like above): `list` returns names, account names and HMAC fingerprints with a
  random value per comparison, no addresses, no values. `get` returns one connector the user has ticked. With "Control from phone and other computers"
  off, a computer hands nothing out; then the user starts from there.
- **The same connector:** same address (without keys, versions, home folder) plus same name, same account or same access; or the noted origin
  (`connectors.twins`), which also holds after renaming. Two different account names are never the same. Same address or same name on the same host, but
  otherwise unclear → "maybe already there", not ticked.
- **Interrupted:** what goes out waits in `connectors.outbox` (only for the chosen computer, `picked`), what comes in waits in `connectors.wanted`. Both are noted before the
  first transfer and are continued one by one.
- **Sign-ins:** the source is only renewed, as always. Sending: `signInForOther` makes the second sign-in here, until then the connector waits (`ask`) or
  is skipped. Fetching: sign in on the computer the user is at, `signInBeside` asks the other one before and after whether its sign-in still works.
  Has the provider ended it, the new one goes to the computer that had it, and the host is noted (`connectors.singleSignIn`): from then on no second one is started.
  This can only be found out by trying once. If the other computer cannot be asked, or only one sign-in is known to count, `signInHere` says so first and
  only signs in on the second click.
- Tests: `tests/connector-compare.test.ts`, and the same check script.

## Google Workspace connectors (`src/main/hub/google-connectors.ts`)

Google runs the MCP servers for Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks and Contacts itself, but offers neither
dynamic registration nor a published identity. Alraune therefore ships a client (type desktop app, any loopback port).

- **Client:** the ID is in the code, the secret comes from `GOOGLE_OAUTH_CLIENT_SECRET` at build time. Without it the catalog
  shows no Google services; a user's own client ID still works. Only the exact Google hosts ever get the shipped client.
- **Permissions:** a fixed minimal set per service instead of everything the server advertises (`scopes_supported`). New scopes
  must also be registered in the Google console and affect Google's app verification.
- **Lasting sign-in:** `access_type=offline` and `prompt=consent`, otherwise Google issues no refresh token. While the Google app is
  in "Testing", refresh tokens expire after 7 days and only registered test users can sign in.

## Live artifacts (stage 1, `src/main/runtime/`)

An HTML page may read data from the user's connectors without being allowed onto the network itself: the iframe stays
`sandbox="allow-scripts"` (without allow-same-origin, without allow-popups), the CSP stays `connect-src 'none'` (`LIVE_CSP` in
`artifact-protocol.ts`: applies to every version with a valid `alraune.json`). Regular pages and boards without a manifest have
had `OPEN_CSP` since 21.12.2026: scripts, styles, fonts, images, media, workers and network over `https:` plus `unsafe-eval`
and WebAssembly, so designs with any libraries (three.js/WebGL, GSAP, p5 …) and web fonts run.

- **Manifest** `alraune.json` in the version folder (`…/v<n>/`, next to the main file):
  `{runtime: 1, capabilities: {mcp: {servers: [{server, match?, tools: [], write?: []}]}}}`. Strictly validated
  (`runtime/manifest.ts`: only known keys, connector names as in validateConnector, tool names, at most
  10 servers × 50 tools, 16 KB). `match` = host of the connector address (exact or `*.example.com`, at least
  two labels after `*.`), in case no
  connector is named like `server`. Invalid file = no capabilities.
- **Creation** only via `artifact_declare` (thread and coordinator; permissions like `artifact_update`, only simple
  HTML artifacts, no designs): new version with manifest, without `html` using the current content; `remove: true` creates a
  version without a manifest. `artifact_update` with HTML and restoring carry the manifest over (same checksum →
  the consent stays valid). The tool description is the guide for harnesses (`runtime/declare-tool.ts`),
  and the thread rules refer to it.
- **Protocol** (`artifact-protocol.ts`): only if the version behind the address has a valid manifest does it put
  `runtime/page-script.ts` at the beginning of every HTML file of the version (not in the board editor, not on the print page;
  in the iPhone preview read-only since stage 5, see there). Without a manifest the response stays byte-identical.
- **Page:** `window.alraune.use('mcp')` (and `window.claude.use`, if free) → frozen object with `callTool`,
  `listTools`, `watchTool(server, tool, input, handler, {refetchInterval ≥ 10 s})` or `null` (no capability, no
  response from the UI after 4 s). A new `MessageChannel` per page load; the port goes to the UI via `postMessage`.
- **UI** (`components/hub/ArtifactRuntime.tsx`, mounted in `PageWithPins` and `CurrentFramePreview`): only accepts
  messages with `event.source` = its own iframe, closes old ports, sets artifact ID and version itself and calls
  `hub.runtime.call`. On `consent_required` it shows the consent dialog (one dialog for simultaneous calls,
  tools can be deselected individually), on `server_not_connected` the notice "Connect connector" (Settings → Connectors).
  At the top right "Live": capabilities, consent, recent calls, "Revoke consent". The small preview
  (`components/ArtifactPreview.tsx`) has the bridge too. The dialog shows the tool description from the last
  connector check and who last changed the page.
- **Broker** (`runtime/broker.ts`), order: validate request (only `listTools`/`callTool`, input as an object,
  64 KB) → manifest of the version (project from the database) → declared? → under `write` → denied → consent (per
  artifact + checksum, tool as `server/tool`; only valid for a confirmed origin – `local` or `team:<author>`
  for versions from sync, recognized by the note "Edited together" – and for the connector IDs found when consenting;
  otherwise it asks again with a reason. Restored versions count like their source. The confirmation
  applies per author: later versions by the same person with the same manifest do not ask again; the author name comes from
  sync and is not separately verified by signature there) → connector active in the project (`connectorUpstream`) → project blocks
  (`connectorPolicy` deny as in the connector proxy, disabled tools) → 30 calls/minute per artifact → tool live
  with `readOnlyHint === true`, otherwise denied (`listTools` also counts toward the limit) → call with a 15 s timeout → response at most 256 KB. Error codes see
  `RuntimeErrorCode` (`src/shared/api/runtime.ts`).
- **Clients** (`runtime/client.ts`): one MCP client per connector and project via `transportFor` (HTTP, SSE, stdio in the
  project folder), refresh OAuth beforehand, closed after 3 min idle or on quit.
- **Storage** (`runtime/store.ts`, `<dataDir>/runtime/`, local, never synced): `consent.json`, `log/<artifact>.jsonl`
  (tool, time, status, duration, size – no content, 256 KB), `cache/<artifact>.json` (last responses per call,
  encrypted, 24 h, 2 MB, keyed per connector ID instead of manifest name). Revoking deletes consent and storage.
- **Navigation** (`index.ts`, `will-frame-navigate`): a frame with a live page may only navigate within the same artifact
  and the same version – otherwise it could carry data out via the address or hand the channel over to foreign code.
- **Limits (honestly):** whatever the page has once, it can display within the page; more leakage than via
  navigation is not known, but image URLs stay restricted to `'self' data: blob:` and `window.open` is
  blocked by the sandbox. `readOnlyHint` is a statement by the server – a server that declares writing tools as
  read-only is not detected. Team sync carries `alraune.json` along as a side file (collab-local.ts);
  a foreign version then requires its own consent. Device handoff carries the whole version folder. Writing via connectors, presence and AI follow in later stages.

## Live artifacts (stage 2): storage and files

The manifest knows two more capabilities; `mcp` is no longer mandatory, at least one must be present:
`capabilities.store: {rules?: {"<collection>": {read, write}}}` and `capabilities.downloads: true` (stored as `{}`).
Neither needs a consent dialog: the storage only contains what the page writes itself, and files only leave
via the save dialog.

- **Page:** `use('store')` → `collection(name)` with `add`, `doc(id)`, `where(field, op, value)` (==, !=, <, <=, >, >=, in,
  array-contains; dot paths for nested fields), `orderBy(field, 'asc'|'desc')`, `limit(n ≤ 500)`, `get`,
  `onSnapshot(cb, onError)`; `doc(path)` with `get`, `set(data, {merge})`, `update(data)` (= set with merge, dot paths),
  `delete`, `collection(name)` (subcollection), `onSnapshot`; `user.id()`. Entries arrive as
  `{id, path, data, owner, updatedAt}`. `onSnapshot` re-reads when the UI sends `{type:'event', topic:'store'}`
  (UiEvent `artifact.store`: own change, another window, sync), and only reports changed results.
  `use('downloads').save(name, content)` → `{saved}` (`mimeType` is accepted but has no effect); content is text, `Uint8Array`, `ArrayBuffer` or `Blob`
  (otherwise JSON).
- **Paths** `collection/id[/collection/id…]`, at most 4 levels, parts `[A-Za-z0-9_-]{1,64}`. A query only returns
  the collection's direct entries, no subcollections.
- **Rules** per collection path with `*` in the ID positions (`raeume/*/nachrichten`), otherwise `"*"`, otherwise the default
  `read: view, write: interact`. Levels: `view` (everyone who sees the page) < `interact` (edit; since stage 3 no longer "Comment only")
  < `admin` (owner/admin in the space; local, unshared projects: always); `owner` = whoever created the entry
  (or admin; creating requires interact; when reading, queries filter to own entries). The level is derived from
  `artifactRestriction(project, design:<artifact>)` (`viewer` and `commenter` → view) and `commentAuthority` (moderator → admin) – never
  from the page. The rules of the version being displayed are what count.
- **Storage** table `artifact_store` (migration `hub-12-artifact-store`, one row per path, `value` = JSON
  `{data, owner, by, at}`, `scope` = `store` or `storeadmin`, deleted with the artifact). Field names `__proto__`,
  `constructor`, `prototype` are forbidden (merging in the main process). Logic in
  `runtime/datastore.ts` (database, permissions, limits) and `runtime/store-model.ts` (pure: paths, rules, queries).
  Limits: 64 KB per entry, 5 MB and 10,000 entries per page, 120 changes per minute; error codes `forbidden`,
  `too_large`, `rate_limited`, `invalid_request`, `not_declared`.
- **Sync** (`sync/collab-local.ts`, `sync/collab-model.ts`): two Yjs documents per artifact, `store:<artifact>` and
  `storeadmin:<artifact>` (collections whose write rule is `admin`), map `records` path → JSON; per entry one
  version wins, different entries merge. Incoming data is only accepted for artifacts of the same project and only
  with a valid path and format, and only from the document the path belongs to according to the rules of the current
  version (admin collections only from `storeadmin:`; writes from the page, by contrast, follow the displayed version).
  Since stage 3, absence no longer deletes anything: deletion is a tombstone (`deleted: true`, see below); rejected entries and entries that remain in
  the previous scope after a rule change stay as they are and are not passed on as deleted either. Because every device creates the storage independently, it is –
  unlike docs – taken into the Yjs document even before the first fetch (`collab.ts`, `onlyKnown`). Without an account the storage stays on the device; device handoff does not carry it
  (`HANDOFF_EXCLUDED_TABLES`).
- **Files** (`broker.ts` → `savePageFile`/`askSavePath` in `hub/download.ts`, the same save dialog as
  "Download"): file name without path and control characters, extensions `txt csv tsv json md xml ics vcf pdf png jpg jpeg gif
  webp xlsx docx pptx` (no `zip`: unpacked programs would carry no quarantine flag), at most 25 MB, 10 per minute, entry in the log. The page never learns the save location.
- **UI:** "Live" also appears without connectors and lists storage and files; `hello` carries the capabilities
  and `userId`.

## Live artifacts (stage 3): team

- **Guests and read links:** no capabilities. `versionCtx` (broker.ts) returns nothing for the `guest` role in the space and for
  pages from read links (`hub_artifact_meta.source = 'link'`) – `use(...)` returns `null`. `link-import.ts` doesn't
  import `alraune.json` anyway.
- **Consent per person:** `consent.json` records the account (`account`, `storeUserId`); if someone else signs in on the device
  or the project is shared with a different account, it asks again with `askAgain: 'account'`. Consents
  are not synced between devices.
- **Connectors per viewer:** the manifest is mapped onto the connectors of the viewer's own device (name, otherwise `match`).
  If one is missing, the UI shows "Connect "X" (host) with your own account" with a button to the connector page; if it is
  set up but switched off in the project, "Switch on in this project" (`inactive` in the response).
- **Writing tools** (only those under `write`; tools under `tools` without `readOnlyHint` stay denied): selectable
  individually in the consent dialog (default: off), with a warning if the page reads from one connector and writes to
  another. Every call responds with `confirm_required`; the UI shows "Confirm change" with the input
  and calls `hub.runtime.confirmWrite` – which allows exactly this call (tool + input) once for 60 s. Write calls
  are never cached, `cache: 'only'` returns `null`; in the log status `write`, without content.
- **Changing without asking** (`shared/live-write.ts`): only allowed if the user's own setting `runtime.liveWrites`
  (Settings › Live pages, default `confirm`) is set to `auto` and – for org projects – the policy is
  `auto`; the policy can therefore only make it stricter (`RuntimeInfo.autoWrite`). Then the consent dialog offers the
  checkbox "Allow changes by this page without asking" (only explicitly, `consent.autoWrite`), and the confirmation dialog offers
  "from now on without asking". Writing tools and fetch methods other than GET/HEAD then run without `confirm_required`;
  this is checked on every call, and if the setting or policy becomes stricter, it asks again. The older per-tool
  `alwaysWrite` only takes effect under the same conditions. The iPhone stays read-only.
- **Storage in a team** (`sync/store-sig.ts`): every entry in shared spaces carries `sig` = Ed25519 by `by` over
  `alraune-store-v1`, project, artifact, scope (`store`/`storeadmin`), path, owner, by, at, deleted and BLAKE2b(data).
  Signed on send (`engine.push` → `stampStoreRecords`, only own entries, `local` becomes the account).
  On arrival (`engine.materializeCrdt` → `writeLocal(storeCheck)` → `checkIncomingStore`): the signature must match
  (unknown key → retry later), `at` must be newer than locally, `by` must be allowed to write (owner/admin/editor),
  admin collections and `storeadmin:` only owner/admin, `owner` collections: the owner stays, changing/deleting only by the owner or
  an admin. Unsigned entries (stage 2 apps) are only accepted as new entries, never to overwrite or delete.
  A local entry only goes into the Yjs document if it is newer than the one there (at equal time: signed replaces
  unsigned) – so a device that has not taken over a newer version does not overwrite it with its old one.
  Two exceptions so that no path can be frozen: a shared version with `at` more than a day in the
  future does not count as newer, and a version this device has rejected (path + fingerprint in the
  setting `sync.storeRejected`, at most 1000 per document) is overwritten by the local state on the next write;
  if a version at that path is accepted later, the path drops off the list.
  Unsigned entries under the own account or `local` are never accepted (otherwise the device would sign them as its own);
  unknown accounts only wait while the member list is incomplete; `at` more than a day in the future
  is discarded.
  **Deletion** is a tombstone (`{data: {}, deleted: true}`): reads and queries don't show it, it counts toward the size
  (5 MB), not toward the number of entries; tombstones are not cleaned up yet.
  **Limits on arrival:** new and grown data is only accepted up to 10,000 entries / 5 MB, oldest (`at`, then path) first –
  the same on all devices, so a device that sends a lot of new data does not displace existing entries.
- **Page permissions apply to the storage:** `share.setArtifactRight` sets a restriction on `design:<id>` also
  on the marks of `store:<id>` and `storeadmin:<id>` (the server cannot link the marks). "Read only" and
  "Comment only" on the page mean: storage readable yes, writable no.
- **Private data per person:** collections under `users/<own identifier>/…` are read and written only by that person (admins
  can't access others' either, manifest rules don't apply there; anyone who may only read can still write their own). Scope `private` in
  `artifact_store`, its own limit; never in the project's Yjs document, incoming data under `users/` is discarded.
- **Limits (honestly):** only the app verifies signatures; a stage 2 device verifies nothing. Private data stays on
  the device for now (not synced between your own devices via the private space). If an admin is demoted, their
  earlier `storeadmin` entries stay valid (checked on arrival). Existing permissions on `design:` from before
  stage 3 only apply to the storage once they are set again; until then the app blocks locally. The three
  permission calls per page run one after another, not as a unit (if one aborts: set again). Private data
  created under `users/local/` before signing in is no longer reachable afterwards.
- **Server: admin storage** (`yjs-s`, `packages/protocol/src/wire-share.ts`): `storeadmin:` goes out with its own prefix
  as soon as the server reports `features: ['store-admin-entries']` in `/v1/info` (otherwise `yjs-a` as before). The
  server only accepts `yjs-s` for appending and compacting from owner/admin (`server/src/rights.ts`
  `checkStoreAdminWrite`); artifact permissions apply to the mark as with `yjs-a` (`crdtTagOf`). Recipients only accept
  `storeadmin:` content under `yjs-s`. For non-admins, `engine.refreshRights` blocks `storeadmin:` (don't send,
  don't compact). Readers and commenters in the space only write `cmt-a` anyway (`checkSpaceWrite`).
- **Org policy "Artifact connectors"** (`OrgPolicies.artifactConnectors {mode: off|read|on|auto, hosts}`, default
  `read`, also `read` when the server sends no field): distributed like "Allowed harnesses", cached in
  `sync.artifactPolicy` (`sync/artifact-policy.ts`, project → organization from `sync.harnessPolicy`). The broker
  follows it: `off` takes `mcp` away from the page (the checksum stays that of the declared manifest), `read` rejects
  `write` tools with `write_not_allowed`, `on` asks per call, `auto` allows changing without asking (see
  above; the app understands `auto` via `parseLivePolicy`, a server without `auto` rejects setting it with 400), `hosts` only admits connectors with a matching address (exact or
  `*.domain`; never local ones) – otherwise `blocked`. Only applies to `mcp`, not to storage and files. Configured in the
  org administration under "Policies". Honestly: a rule for cooperative apps, not a lock (like the harness list).

## Live artifacts (stage 4): room, answers, Claude pages

- **Room** (`runtime/room.ts`, capability `room: { topics? }`): presence and short events between open pages,
  nothing stored. Every open page is an instance (`ArtifactRuntime` assigns them per channel, `closeInstance` on
  close); `runtime/ipc.ts` tracks the instances per window and also cleans them up when the window closes,
  reloads or crashes. Rooms are `<artifact>/<name>` (default `''`). On a single device the hub relays directly. Limits:
  event 16 KB, presence 4 KB, 20/s (bucket 40), 10 rooms per page, 200 participants; heartbeat 15 s, gone after 45 s.
  Levels: `view` only sends presence, `interact` events, topics with `admin` only owners/admins – checked at the
  sender **and** at the receiver (`roomIncoming` with the sender's role from the member list).
- **Room across devices** (`sync/room-relay.ts`): only if the server reports `features: ['room-relay']` in the live `hello`,
  otherwise everything stays local. Mark = `artifactTag(object, 'room:<artifact>/<room>')`, content sealed with the object's content
  key (aad `alraune-room-v1\n<object>\n<mark>`). The server (`server/src/live-rooms.ts`) relays to
  the other connections in the same room, stamps `from: {account, conn}` and reports `room.left` when a
  connection leaves; members of the space except guests may enter. The server processes each connection in
  order, re-checks senders after 60 s and all listeners every 30 s (anyone unchecked for more than 3 minutes gets nothing).
  Receiving runs in the app in its own bounded chain (500), separate from sending.
- **Answers** (`runtime/ask.ts`, capability `ask`): short runs via `HarnessAdapter.sample` – so far only Claude Code
  (`claude -p` with `--tools ""`, `--strict-mcp-config`, `--setting-sources project`, `--no-session-persistence`,
  `--max-turns 1`, its own system prompt, a throwaway folder). Consent in the dialog (its own checkbox), blocked if the
  organization does not allow the harness. Limits: 32,000 characters in and out (`truncated`), one per page at a time,
  6/min and 60/day per page, 200/day per device (history in `runtime.askHistory`), 120 s; abort via `signal` and when
  the page closes. Intermediate states arrive as `ask.text` pushes.
- **Claude-compatible:** `window.claude.use('db'|'room'|'sample'|'user'|…)` (unless the page uses `window.claude` itself).
  `db` is the storage with snapshots (`exists`, `data()`); Claude's private paths `data/users/<id>/…`
  live under `users/<id>/data/…`. `artifact_declare` accepts `claude_capabilities` and maps them
  (`runtime/claude-import.ts`): db rules (`{x}` → `*`, `self` → `owner`), room, sample → ask, mcp (tools by
  read/write of the own connector), downloads; whatever doesn't fit is noted in the response.

## Live artifacts (stage 5): network, refresh, iPhone

- **Network** (`runtime/fetch.ts`, capability `fetch: { allow: [url | { url, methods?, secrets? }] }`, at most 20):
  entries are `https://host/pathprefix` without port, credentials, query, IP literal, `localhost`, `.local` or
  single-label names. A target only matches if the host is equal and the path starts with the prefix (at a boundary); encoded
  slashes and `..` don't count. Methods: GET by default; GET/HEAD run freely after consent, all others
  ask on **every** call (`confirm_required` with `confirm` = method, host, address, body as in the page – with the
  placeholder, never the value; "always" as with writing tools). Consent per host (checkbox in the dialog,
  `consent.hosts`). Org policy: `off` → no fetch, `read` → only GET/HEAD, `hosts` → only these targets.
- **SSRF:** every hop (including every redirect) is checked again against the list, the method and the secret allowance,
  the name is resolved, and **all** answers must be public (no loopback, RFC 1918, CGNAT/Tailscale,
  link-local incl. the metadata address, ULA, multicast, documentation networks, IPv4-in-IPv6 incl. NAT64/6to4). The connection goes to
  the verified IP (`lookup` pinned, SNI = host), no agent, no system proxy. At most 5 redirects;
  303 (and 301/302 after POST) become GET without a body.
- **Secrets** (`runtime/secrets.ts`, Settings › "Live pages"): name, value, hosts; stored
  encrypted with the cipher of the connector secrets (safeStorage), the UI only sees names and hosts. The
  page writes `{{secret:NAME}}` only in headers and body (rejected in the address). It is only substituted if the
  manifest entry names the secret **and** the vault allows it for exactly this host – per hop; a
  redirect to a host for which the secret is not allowed aborts. Writing methods only follow
  307/308 on the same host. Responses (body and allowed headers) are searched for the value, its
  URL and Base64 forms, JSON escaping and whole substituted header values, and redacted
  (`[geschwärzt]`, counter `redacted`); binary responses after a call with a secret are rejected.
- **Limits and log** as with mcp: 30/min combined, body 64 KB, response 256 KB, 15 s, 20 headers. Log entry with
  `server: 'fetch'`, `tool: '<METHOD> <host>'` – no path, no query. fetch is not cached.
- **Page:** `const net = await window.alraune.use('fetch')` → `net.fetch(url, { method, headers, body })` → object with
  `ok`, `status`, `headers.get()`, `text()`, `json()`, `arrayBuffer()`, `redacted`.
- **Scheduled refresh:** `watchTool` calls with `cache: 'watch'`; the broker remembers such read calls
  encrypted (`runtime/watch/<artifact>.json`, at most 20, per manifest checksum). In the "Live" window,
  "Refresh regularly" (15 min, 1 h, 4 h) can be switched on – with its own confirmation, stored as
  `consent.refresh`; revoking or a new manifest switches it off. The schedulers' 30 s tick (`hub/scheduler.ts`,
  `onSchedulerTick`) calls `refreshLiveArtifacts`: only the current version with valid consent, not if the project
  has been handed off to another device, via `runtimeCall` with all checks; results only go into the encrypted
  storage. No catching up: the first interval runs from switching on or app start, and only while the app is running.
- **iPhone** (`handoff/remote.ts`): the preview token now also binds the version; `remoteRuntimeOpen` reports the
  read capabilities (mcp, store, fetch). The preview gets the same runtime script; in the app,
  `mobile/src/lib/artifactRuntime.ts` (injected before the content) accepts the connection and forwards every request via
  `POST /leitstand/remote/artifact-call {token, req}` to the Mac. `remoteRuntimeCall` only allows `listTools`, `callTool`
  (no declared write tools, not even with "always"), `store.get`/`store.query` and `fetch` GET/HEAD;
  consent is only possible on the Mac ("Open the page once on the Mac and consent there"). No rooms, answers, downloads,
  no pushes (storage events) on the iPhone. The token is valid for 10 minutes; after that the page shows "Preview
  expired" and "Reload preview" fetches a fresh one.
- **Consent per host applies per hop:** even a redirect to a host that is on the list but deselected
  or blocked by the organization aborts with `blocked`.
- **Known limits:** redaction only recognizes the forms listed – a converted, shortened or differently encoded
  echo of the secret stays visible; a service you give a secret to can therefore play it back. Older apps
  (stage 4) don't know `fetch` and consider manifests with it invalid (the page loses all capabilities there).
- **Concept: shared connection via the owner's device** (not built). Goal: team members without their own connector
  or secret read via the device of the person who owns the page. Path: the room relay from
  stage 4 (sealed with the object key, messages up to 24 KB, larger responses in chunks). Flow:
  request with artifact, version, tool/address and input → the owner's app checks the sender's membership and role,
  the owner's own consent **per requesting person** (confirmed once, revocable at any time), only
  read calls, separate limits per person → executes with its own credentials and replies sealed. The owner's secrets
  are never used for others (fetch with `{{secret:…}}` stays with the owner). Needs no new
  server service, only one message type in the room; open: the owner's device must be online, responses via the relay
  count against its limits, and the server sees the size and timing of the requests.

## The project chat stays free (`src/main/coordinator/prompt.ts`)

While a coordinator turn runs, new messages in the project chat wait. So the coordinator only does what is quick (answers,
passing on, memory, schedules, small steps) and hands everything else to a thread:

- **Belongs to a task a thread already has** (change, correction, addition, answer, builds on its result): `thread_message` to
  that thread, also while it is working. The message goes into the running work (see "Messages during a run"), and the thread
  rules (`MID_RUN_RULE` in `threads/manager.ts`) say to adjust the current task instead of treating it as the next one.
- **A task of its own:** `thread_start`, also when a working thread covers a similar topic. There is no limit on parallel
  threads; within one thread, work is sequential. Exceptions: the task needs changes that are not applied yet, or would
  change the same files in a project without Git worktrees.

- **Enforced by the tools:** the coordinator has no tools that write whole pages (`artifact_publish`, `artifact_update`,
  `artifact_declare`, `design_create`, `design_set_board`, `design_add_board`, `whiteboard_create`). It can still read, export,
  answer comments, rename or arrange boards (`design_update`) and edit a few notes (`whiteboard_edit`).
  `COORDINATOR_MCP_TOOL_NAMES` in `src/main/mcp/endpoint.ts` is the list.
- **One card per answer:** messages the user writes in the project chat while a thread or the coordinator is working do not
  split its artifact card (`upsertArtifactCard`); only a new task does.

## The coordinator reports on its own (`src/main/coordinator/auto-reply.ts`)

When a thread is finished (`review`/`done`), fails (`failed`) or has a question (`needs_you` or a thread's `decision_request`,
decision `kind: 'choice'`; permission requests don't count), the coordinator writes a
short message in the project chat without any user action (role `coordinator`, meta `auto: true`, `threadIds`, `threadTitles`; the UI
shows a link per thread above it, `AutoThreadLinks` in `ChatCards.tsx`). It is only triggered by its own
events (`thread.finished`, `onDecisionCreated`), never by `onCoordinatorNote` – notes without a wake request trigger nothing.

- **Origin:** only runs that the coordinator triggered get their own follow-up. The thread manager remembers
  per thread who gave the last input (`threadRunOrigin`): start (`startedBy`), follow-up message (`from`),
  resume (`resumeThread(…, { by })`: UI `user`, `thread_resume` `coordinator`; device handoff and
  resumption after a restart leave the origin unchanged). Not in memory (restart): the last input in the transcript
  (message from the user or the coordinator), `coordinator` without any input. `thread.finished` carries `origin`; questions via
  `decision_request` read it at the event. What the user started or wrote directly in the thread, they follow
  there – for that, only the completion notice is shown.

- **Bundling:** a window of 25 s from the first event; per thread the last event counts. When triggering, it checks
  whether it is still worth mentioning (question still open, thread still in the project).
- **Grouped update** (from two events, `DIGEST_MIN_EVENTS`): one sentence, then "Done", "Still working" and "Needs you" with
  one line per thread, then a recommendation. The model only writes the sentences (JSON, `digestRole`,
  `parseDigestWords`); `buildDigest` sorts the threads by their status when the message is posted, adds other running or
  waiting threads (up to 5 each) and asks whether to apply open changes. Meta `digest: true` and `covers` (IDs of the
  done/error notices it contains): the chat hides these notices (`withoutCoveredNotices`), they stay stored. If the user
  wrote in the meantime, nothing is covered. Unusable JSON → no message, the notices stay.
- **One result, one message:** a message about a single thread also covers that thread's notice (`meta.covers`) and shows the
  question about its changes itself (`ApplyQuestion`). If it cannot (the user wrote in the meantime, the thread is working
  again), it is dropped and the notice stays.
- **Short:** notices show the first paragraph of the thread's result, the rest is folded away (`foldText`); the thread rules ask for one or
  two plain sentences there and details below. The coordinator leaves paths, commands and intermediate steps to the thread.
- **Thread titles as links** (`shared/thread-links.ts`): stored text contains the plain title; the project chat turns
  titles in coordinator text into links with a symbol. Short one-word titles only in quotation marks or at the start of a line.
- **Never in between:** if a coordinator turn of the user is currently running, it retries after another window. If a
  user turn takes the notes along (`takeCoordinatorNotes` → `onCoordinatorNotesTaken(projectId, taken)`), the
  own follow-up is dropped **only for the threads whose note "Thread … has finished" it took along** (notes carry
  `threadId` and `finished`). Questions via `decision_request` leave no note and stay; an empty list
  discards nothing.
- **Cap:** at most 6 own turns per hour and project (starts are counted, including failed ones); beyond that only the
  completion notice is shown.
- **Kill switch:** Project settings → Notifications → "Coordinator reports back" (`ProjectNotifyPrefs.coordinatorAuto`,
  on by default).
- **Loop protection:** the turn runs in its own throwaway session (`threadId` `coordinator-auto:<projectId>`, no
  `--resume`) **without** Leitstand tools and without connectors (`mcp.url` empty, `extraMcp` empty). So it cannot start or message a
  thread and therefore cannot trigger a new event. Claude Code additionally gets
  `--strict-mcp-config` without `--mcp-config` for this (it also loads no MCP servers from the user configuration).
- **Small context:** system context `AUTO_REPLY_ROLE` (a few lines) and as the task only `<ereignisse>` (per event
  title, kind, summary up to 700 characters) and `<projektstand>` (project name, up to 5 open threads). No history,
  no memory. The main session learns about the follow-up on the next turn via the usual summary (`since`).
- **Failure:** limit (recorded by `markHarnessLimited`), error, timeout (120 s) or empty answer → log only,
  no message in the chat; the completion card stays.
- **Model per harness** (`autoReplyModel`): the harness is always the project's coordinator harness. Order:
  1. A routing rule for this harness whose name or keyword contains "Rückmeldung"/"Kurzmeldung" → its model and effort.
  2. The first model from the harness detection's model list that sounds small (`haiku`, `flash`, `mini`, `nano`,
     `lite`, `small` – only as a word part after the start, `-`, `/`, `_`, `.` or `:`; "gemini-2.5-pro" is not "mini",
     `pickSmallModel`).
  3. Fixed fallback: Claude Code `haiku`, Gemini CLI `gemini-2.5-flash`. Codex, OpenCode and Grok: no fixed fallback
     (the CLI's default model) – for them a rule as in 1 helps.
  Effort: the harness's lowest level in each case (`low`; Gemini has no levels). Exception Claude Code with Haiku: no
  `--effort` (whether Haiku accepts effort is unverified); a rule with an explicit effort still applies.
- **Cost:** event `coordinator.auto` with `costUsd`/tokens; the project's cost overview (`review/costs.ts`) counts
  it in the total (not toward a thread). Quota: the parsers report tokens themselves as with every run (`reportUsage`,
  Claude Code and Codex). The normal coordinator turns (`coordinator.turn`) are still not in the cost overview.
  For Codex, Gemini, OpenCode and Grok, "without Leitstand tools" means: no Leitstand server in the configuration;
  own MCP servers from these CLIs' user configuration may be loaded, but are not
  allowed in coordinator mode (read-only).

Coordinator tools for threads (`tools.ts`): `thread_stop` (reason optional; calm status line in the project chat
"Thread "X" paused – reason", meta `stoppedBy: 'coordinator'`), `thread_resume` (only status `stopped`/`failed`, otherwise
a hint to use `thread_message`; calm line in the project chat "Thread "X" resumed", meta `resumedBy: 'coordinator'`; in the
thread the status line "Resumed by the coordinator." and the hint as a coordinator message – "from the coordinator" like
`thread_message`; with a hint additionally the handoff note `messaged` below the user message), `thread_rename` (Markdown is dropped as on creation, `plainInline`, at most 120 characters), `thread_merge` (squash
via `review/merge.ts`) and `thread_discard`. The last two only work for status `review` and only in a turn triggered by a
chat message (`hasTurnOrigin`). Answers to a thread's result stay with that thread; a failed `thread_merge` never leads to a
new thread (rule in `coordinator/prompt.ts`, repeated in the tool texts): conflicts go back to the same thread, open files in the way go to the user. A finished thread shows as plain text in the project chat (`ThreadResult.tsx`): short
summary plus the question whether to apply the changes, only under the thread's latest notice (`shared/thread-result.ts`).
The user answers in the chat; file list, cost and buttons are in the thread. All check
project membership and locks (project and thread, device handoff).

Reactions (`messages/reactions.ts`, stored in `meta.reactions`): the user toggles their own; the coordinator and
harness set their own with `message_react` and remove them with `message_unreact`. Status reactions as in Claude
are set by the app itself (name "Coordinator"): `noteRoutedThread` sets 👀 on the handed-off user message (an old ✅
is removed); on `thread.finished`, `settleRoutedReactions` turns it into ✅ as soon as all threads of that message are
`review`/`done`, and only removes 👀 if one is `failed`/`stopped` and none is running anymore. `needs_you` leaves 👀
in place. `clearThreadWorking` removes a forgotten 👀 by the harness in the thread at the end of the run.

## Runa: second opinion above all projects (`src/main/runa/`)

Runa is not a second coordinator. She knows a project's goal (goal document, `goal.ts`), looks at the actual state and says
whether it leads there. The model only answers in JSON (`prompt.ts`), every consequence is decided in `service.ts`.

- **Called in:** button in the "Runa" tab of a project or `@Runa` in the project chat (`addressesRuna`, checked in the IPC
  handler of `chat.send`, so it also works from the phone). Her answer is a message of role `coordinator` with `meta.runa`;
  the text starts with `**Runa:**` so that phones and older versions attribute it. She changes nothing: handing it to the
  coordinator and saving a suggested goal are clicks.
- **Tag:** in the project chat the input field and your own messages show `@Runa` as a tag (`linkSegments` with `mentions`); the text itself stays
  `@Runa`.
- **Mandate** (`runa_mandates`, one per project): role, tone, goal, done list (with `met`: which points were proven at the last look), rounds; the
  rights (`watch`, `nudge`, `lead`) are one setting for all projects. She
  looks after a finished thread (40 s, after the coordinator's own report), after the coordinator's answer and with the
  heartbeat. "Nothing to object" only goes into the diary (`runa_log`).
- **Heartbeat:** compares a fingerprint of threads, last message and goal without a model; only a change costs a run.
- **Limits:** rounds per mandate, runs per day, hours of the day, one run per project at a time, no repeat after an error for the
  same state. Afterwards she waits for the user (`waiting`, notification via `runa/events.ts`); any message of theirs in the
  project chat starts the rounds again.
- **No approval through her:** she runs with the coordinator's read-only role, without the app's tools and connectors. What she
  passes on is a turn of its own without the origin of a user message (`sendFromRuna`), so `thread_merge` and `thread_discard`
  refuse there. For everything else that needs the user (schedules, publishing) there is only the rule in the prompt.
- **Language:** she writes in the language the user is writing in right now (`languageBlock`: their latest messages go along), not in the
  one of the app; labels and buttons around it stay in the app's language.
- **Harness:** the fixed one from her settings, else a different one than the one that did the work, else the coordinator's.
  Model and effort can be set for the fixed one (`modelFor` in `run.ts`) and are dropped when the harness changes; without them the
  coordinator's choice applies on the same harness, else the default of the CLI.
- **Own view:** `runa.tell` answers across all projects and passes tasks on to coordinators if the user asks for it.
- **Look:** follows the screen design of Runa: lilac tokens (`--c-runa*` in `styles.css`), building blocks in `components/runa/parts.tsx`.
  Everywhere else in the app the main button stays black; only Runa's is blue. Her panel has two forms: calling in and sending away, and
  from round 1 of a task on the round with done list and "two heads" (`runa.brief` → `heads`: who builds, who really checked last).
- **Withdrawn objections** (`withdrawn`) stay visible in the message, but send nothing back.
- **Figure:** `components/runa/figure.js` (three.js, loaded lazily, at most 30 frames per second, lowers its quality on slow
  devices); without WebGL a picture of the same mood stands there.
- Mandates and diary belong to one device (not synced, not handed off). In projects of another computer `@Runa` is answered over there; her
  tab and the buttons of her messages are missing here. Runa reads files and changes, she cannot run or click
  anything herself.
- Check in the real window: `scripts/check-runa.cjs` (fake harness, scenario `runa`); tests: `tests/runa.test.ts`.

## Agreements coordinator / routing / MCP

- **Streaming in the project chat:** `message.delta` only carries the **new chunk** in `text` (append). `messageId` is a provisional
  stream ID (`stm_…`), not a message ID. The finished message then arrives as `message.created` (role `coordinator`)
  with `meta.streamId` = the same stream ID; the UI then replaces the provisional bubble.
- **Storing the routing decision:** `startThread({ routing })` stores it via `recordRoutingDecision` (thread manager).
  The coordinator then checks `latestRoutingDecision` and only stores if there is none yet.
- **Cards in the project chat** (`role: 'coordinator'`): `thread_card` (meta `threadId`, `harness`, `reason`),
  `routing_card` (meta `ruleId` + `variant: 'saved'` = "Routing saved" with Undo = `routing.deleteRule`;
  `variant: 'weakened'` = detected rule overridden too often; meta `suggestionId` + `variant: 'suggestion'` = suggestion with
  `routing.acceptSuggestion` / `routing.rejectSuggestion`), `decision_card` (meta `decisionId`, also in the thread for a
  thread's `decision_request`), `artifact` (meta `artifactId`, for threads additionally `threadId`, `threadTitle`).
  Messages from threads to the coordinator: role `thread`, kind `text`, meta `threadId`, `threadTitle`.
- **Handoff rows like claude.ai** (`src/main/coordinator/turn-origin.ts`, `src/shared/thread-routing.ts`):
  `sendChat` remembers the identifier of every user message, `drain` assigns it to the turn that answers it
  (`beginTurnOrigin`/`endTurnOrigin`). `thread_start` and `thread_message` call `noteRoutedThread` and record on the turn's
  **latest** user message `meta.routedThreads: [{ threadId, title, action: 'started' | 'messaged' }]` (one row per
  thread, "started" stays "started"), followed by `message.created` with the changed message. The
  project chat shows "New thread "…" started" or "Handed off to thread "…"" below it (`RoutedThreads` in
  `ChatCards.tsx`, clicking opens the thread, current title from the thread list). A turn without a user message (or a
  tool call outside a turn) records nothing. **Sync/sharing: deliberately local** – `routedThreads` and
  `userWords` are not in `META_KEYS` (`sync/records.ts`), a received update keeps them; on the other device
  the row is missing, just like the thread cards (`thread_card` is not synced either).
- **Coordinator messages in the thread:** the start task (`startedBy: 'coordinator'`) and `thread_message` appear with role
  `coordinator` in the thread; with the optional tool parameter `user_words`, `meta.userWords` is added. The UI
  shows them on the right, marked "from the coordinator", with the user's words expandable (`FromCoordinator.tsx`). The marking
  only depends on the role and therefore also applies on other devices; the user's words stay local (see above).
- **Written directly in the thread:** `sendToThread(…, { from: 'user' })` and a directly started thread (`startedBy` not
  `coordinator`, not "No project") store a sentence for the next coordinator turn via `pushCoordinatorNote(projectId, note, { wake: false })`
  ("The user wrote directly in the thread: "Title" (thr_…) – first sentence", without the
  attachment block, at most 200 characters). `wake: false` means: pure context, no reason for its own turn – anyone listening on
  `onCoordinatorNote` to trigger turns checks this. Currently nobody listens there with a turn (the own follow-up
  depends on `thread.finished`/decisions); the switch is the agreement for future listeners. `from: 'user'` also comes via the dispatcher (doc comment to
  a thread); that also reports a sentence.
- **Harness availability for the router:** `routing/availability.ts` reads `listHarnesses()` from `harness/registry.ts`
  (or a provider set via `setHarnessInfoProvider`). Limits: `markHarnessLimited(harness, resetsAt?)`.
- **MCP server:** `getMcpEndpoint({ projectId, threadId })` returns `http://127.0.0.1:<port>/mcp?project=…&thread=…` and the
  bearer token. Permission prompt: `--permission-prompt-tool mcp__leitstand__permission_request`; the answer is text JSON
  `{"behavior":"allow","updatedInput":…}` or `{"behavior":"deny","message":…}`. Long tool calls (decisions)
  block until you answer – for Claude Code set `MCP_TOOL_TIMEOUT` higher if necessary.

## Comment pins on Markdown and PDF (src/renderer/src/components/hub/DocPins.tsx)

- Markdown pins attach to a block (`block:N`, index over h1–h6, p, li, pre, blockquote, td, th, img), PDF pins to a
  page (`page:N`, position in pt from the top left). `library.ts` validates both anchors; older versions keep showing the old preview.
- Every view shows Markdown rendered (content panel, preview dialog, detail view, a thread's result files),
  never as raw text. The stored preview page (`index.html` next to the source, for the iPhone preview and iframe) is built by
  `hub/markdown-page.ts` with micromark/GFM; the artifact scheme re-renders older raw-text pages from the source when serving them.
- PDFs are rendered by `pdfjs-dist` (devDependency, bundled). Pages only draw when near the viewport and release the canvas when far
  away. The Vite plugin `pdfjsAssets()` in `electron.vite.config.ts` copies CMaps, standard fonts, wasm and ICC profiles to
  `out/renderer/pdfjs/`; the data comes via `hub.artifacts.pdfData` (only .pdf, ≤ 64 MB).

## Remote control by the iPhone app (src/main/handoff/remote.ts)

The app under `mobile/` is a remote control: no harness runs on the iPhone. It talks directly within the tailnet to the
device handoff's peer server (own Tailscale IP, port 47821, `x-leitstand: 1`, no `Origin`).

- `POST /leitstand/remote/call {channel, args}` → `{result}` or status ≠ 200 with `{error}`. Only channels from `REMOTE_CHANNELS`;
  `sanitizeArgs` validates per channel and strips what the app may not set (`accountId` for `threads.send`,
  `threadIds` for `handoff.start`, everything except title/prompt/harness/model/effort for `threads.start`; model and effort
  only as plain names, never like a CLI switch). The handlers are the same as for the UI (`localHandler` from
  `ipc/handle.ts`); they check locks (`lockedByDevice`) themselves.
- `GET /leitstand/remote/events?after&boot&wait` – long poll (≤ 25 s) over a ring buffer of UiEvents (only the
  `FORWARDED_EVENTS`). `bootId` changes with every start; overflow, a foreign bootId or a smaller counter → `reset: true`,
  the app reloads everything. Text deltas are appended to the last not-yet-fetched delta of the same message.
- `remote.status` (CPU from loadavg, memory, active threads) is answered by the bridge itself, without an IPC channel.
- Since 2026-12-20 additionally: chats without a project (`inbox.ensure`), switching model, moving a thread, artifact versions,
  comments ("Have it changed") and thumbnails, toggling connectors/skills/plugins, routing rules,
  quotas and permissions (read-only) and uploading attachments (`attachments.data*`, chunks as Base64 ≤ 192 KiB,
  file name without path and without a leading dot). `trimResult` sends connectors without commands, URLs and environment, and
  permissions without folder and tool lists.
- New project from the phone: `projects.folders`, `projects.makeFolder`, `projects.addFolder` (`src/main/projects/folders.ts`).
  Only names of folders, only below the home folder, external drives, the default projects folder and folders that already contain projects; hidden folders,
  `~/Library` and the app's data folder never. Links are resolved first. A folder becomes a project only once, the home folder or a
  whole drive never. `projects.create` (any path) stays reserved for the computer itself. If macOS asks for permission on the Mac, the
  call ends after 10 s with a hint.
- New project on another computer (dialog "New project", field "Device"): `projects.devices` lists the own computers with the reason why one
  can't be chosen; `projects.folders`, `projects.makeFolder` and the GitHub channels take a `deviceId` for it (dropped when it comes from
  outside). `projects.createOn` → `projects.setUp` over there (`src/main/projects/set-up.ts`): the caller gives the project ID, so asking
  again never creates a second one; the answer is a long poll, `null` = still working. Nobody asks for 60 s → aborted and cleaned up.
  `projects.settle` clears up an unclear outcome after a broken connection: it says whether the project exists, otherwise a request with that ID that arrives late is refused once.
  GitHub clones over there, with the sign-in over there, into a hidden folder `.alraune-clone-…` that is renamed only when complete;
  leftovers are removed at the next start (`sweepClones`). Sign-ins never travel; folder names, paths, repository names and the account name do.
  Only the person's own devices: on top of `whois`, tagged Tailscale nodes (`TAGGED_LOGIN`) are refused for these channels, since a tag says
  nothing about whose device it is. `remote.status` says `newProjects: true`; without it the computer counts as too old.
  Tests: `tests/project-set-up.test.ts`, with two instances `scripts/check-new-project-device.cjs`.
- Harness, model, effort and account from the phone: `coordinator.effective`/`coordinator.set` for a project, `threads.setModel` and
  `threads.send` with `{harness, switchMode}` for a thread, `accounts.setThread` for its account. Accounts are only chosen; adding and signing
  in stay on the computer. `remote.status` says `harnessSwitch: true`, because older versions silently drop the switch.
- Runa from the phone: all `runa.*` channels and the event `runa.updated`; a mandate keeps the rights from her settings. Threads can be
  deleted (`threads.deletePreview`, `threads.delete`): only what the phone confirmed is stopped or thrown away.
- Artifact preview: `POST /leitstand/remote/artifact-token {artifactId}` (with header) → token for 10 min, bound to the
  Tailscale node. `GET /leitstand/artifact/<token>/<path>` needs no `x-leitstand` header, because the
  app's WebView cannot set a header for subresources; `whois` still applies. Resolution and CSP as with the
  `leitstand-artifact://` scheme (`readArtifactForRemote` in `artifact-protocol.ts`), without editor, playback and print additions.
- Share an artifact (`handoff/artifact-share.ts`): `remote.artifact.options` lists the same file formats as the download menu and says
  whether a read link is possible. `POST /leitstand/remote/artifact-download {artifactId, format, version?}` builds the file in a temporary
  folder and returns `{path, name}`; the phone fetches it from `/leitstand/media/<token>/…` (same device only), after 10 min the file
  is removed. `remote.artifact.link` creates a read link like the link dialog (7 days, scripts on) or returns one of this Mac that
  already shows the current version; older links are never changed. Live pages go out without their live data.
- The phone's sidebar looks like the one on this Mac: own order, chosen symbols, sorting and opened artifacts live in the window
  (localStorage). `lib/sidebarReport.ts` reports them (`sidebar.report`, never callable from outside), `projects/sidebar.ts` keeps the last report,
  so the phone gets it without a window too. `sidebar.view` hands it out with the pins, the pinned projects of other computers (`peerPins`) and a version per own image, `sidebar.images` the images
  themselves, at most 120 px. Changes come as `sidebar.updated`. The phone writes nothing back, what was opened there counts only there.
- Simulator: channels `remote.sim.*` and the live picture, see "Simulator".
- Writing calls are logged as event `remote.call` (channel, device name), but not touches, texts and rotation for the simulator.
- **Trust model (decision 2026-12-19):** every device with the same Tailscale login may control, i.e. start threads
  (= execute code) and answer approval cards. This is the same boundary as for device handoff, which already
  lets you import projects and resume threads. To switch off: Settings → Devices → "Control from phone and other computers"
  (`remote.enabled`, on by default; off → all `/leitstand/remote/…` return 404). Per-device pairing comes later.
- The app's contract (`mobile/src/api/contract.ts`) mirrors types from `src/shared`; `tests/remote-bridge.test.ts`
  checks channels, harnesses, statuses, labels, port, inbox identifier, attachment format and permission levels against the desktop.
  Sync fallback and real push notifications (APNs) are not built yet; the app notifies locally as long as it receives events.

## What a device handoff would replace (`src/main/handoff/changes.ts`)

- After every handoff both devices remember the common state in `<dataDir>/handoff/state/<project or chat>.json` (checksum per file, commit per
  branch, tag, stash and detached worktree). `/handoff/check` returns what differs from it on the target; the source drops what it has itself, so
  work on the source alone never asks. Without a remembered state only what is younger than the lock counts.
- Anything left: `performHandoff` throws `HandoffChangesError` before a thread is paused. The window calls with `ask` and gets the changes back
  instead. For the phone and the coordinator `question.ts` puts the same question into the project chat as a card (`meta.handoff`); only its
  option “Replace anyway”, answered through `decisions.answer`, starts again. No tool can answer it, and the peer server refuses `decisions.answer`
  from its own computer. `replace` confirms exactly the state shown; offer and commit compare it again.
- The replaced files and the `.git` folder with own commits go to `<dataDir>/handoff/replaced/<project or chat>` first, only the last backup stays.
- Not looked at: build folders, artifacts, Claude transcripts and memory, Git's own files except hooks.
- Check run: `scripts/check-handoff-changes.cjs`.

## Projects of the other computers (`src/main/handoff/peers.ts`)

- Every computer shows the projects and chats without a project of the user's other reachable computers and controls them, without a
  handoff. It is the same bridge the phone uses: calls go to `/leitstand/remote/call` over there, live events come by long poll. The
  other computer checks and answers; nothing is copied, runs stay there. Switching accounts (`accounts.setProject`, `accounts.setThread`) is refused for
  devices that Tailscale assigns to a tag: they all count as the same login. Off over there (`remote.enabled`) → not visible here.
- `COMPUTER_CHANNELS` in `remote.ts` are allowed in addition to the phone's `REMOTE_CHANNELS`; `mobile/src/api/contract.ts` doesn't know them.
- **Who owns a project:** active here = this computer. Not here, or locked here for that device (`lockedByDevice`) = the other one. IDs stay
  the same on both sides; only "No project" exists everywhere under one ID and is called `prj_inbox@<deviceId>` here (`src/shared/api/peers.ts`).
- **Routing:** `setPeerRoute` in `ipc/handle.ts` asks `peers.ts` before every UI call. `FORWARD` is sent there, `REFUSE` answers "only works
  over there", everything else stays here. Threads, messages, decisions and artifacts are recognized by IDs learned from answers and events;
  an unknown thread is looked for once. Only UI calls are routed, never those of the bridge or the main process, so nothing goes in circles.
- Files are named by path, and the same path can exist on both computers: they are fetched from there only while a chat from there is open.
  Artifacts and videos come through the usual schemes (`leitstand-artifact://`, `leitstand-attachment://media/`), passed on from there.
- Events from there go only to the windows (`emitToWindows`), not to the phone or sync. `peers.updated` = the lists have changed.
- In the UI `project.device` marks such a project. `s.projects` stays purely local, `s.peerProjects` has the others. Only over there: harness
  of a running thread, signing in to accounts, terminal, Finder, simulator, project settings, sharing, editing artifacts, live data of pages.
- "Bring here" (`peers.bringHere`) starts the normal device handoff from the receiving side.
- **Pinned here** (`peers.pin`, `handoff/peer-pins.ts`, settings `peers.pins` and `peers.pinIcon.<id>`): only on this computer, the other one is not
  told. Name, color, image and device are kept, so the entry stays in place as `device.offline` while the computer is unreachable. A project
  with an own row here (handed off from here) uses the pin of that row. Deleted there → the pin goes; archived there → hidden until restored;
  handed off to this computer → `importTables` moves the pin to the own row, and an existing row that is not archived keeps its pin whatever the source has.
  The phone app gets the IDs as `peerPins` in `sidebar.view` and shows those it knows from the other computer. The desk buddy only knows a
  computer's own projects: such a pin does not show there.
- Tests: `tests/peers.test.ts`; two real instances against each other: `scripts/check-peers.cjs`, for pinning `scripts/check-pin-peers.cjs` (also runs on a Mac).

## Scheduled tasks (`src/main/hub/scheduler.ts`, `schedule-tools.ts`)

- One scheduler for everything recurring, 30 s tick in the main process, visible under Library › Scheduled tasks.
  Rhythm `daily`/`weekly` (local time) or `interval` (every N minutes, at least 5, rounded to full minutes).
- Target per run: `coordinator` (project chat), `thread` (a new thread per run) or `followup` (message to an
  existing thread, `target_thread_id`). Follow-up messages go to `sendToThread` with `from: 'schedule'`: role user,
  `meta.scheduled`, but no coordinator note per run. If the target thread is deleted, the task switches itself off.
- Threads and the coordinator create tasks via MCP: `schedule_create`, `schedule_list`, `schedule_delete`. In a thread
  the default target is that thread (followup), for the coordinator the project chat. `created_by` records who created it.
- **Several computers** (`hub/schedule-devices.ts`): a task is stored on exactly one computer and only that one runs it. Every computer shows all of
  them: `hub.schedules.devices` has this one first, then the others through `handoff/peers.ts` (`hub.schedules.host` over there, a computer channel).
  The last known state is kept in the setting `peers.schedules` and shown locked while a computer is unreachable. An older version there answers 403 → "update it there".
  Times apply in the time zone of the computer that runs the task (`ScheduleHost.timeZone`).
- **Another computer for a task** (`moveSchedule`): paused copy there under the same ID → pause here → turn on there → delete here. Wherever that breaks off,
  the task still exists and at most one computer runs it. Turning on, by switch or by saving, is refused while another computer runs the same ID or has a copy that
  can't be checked right now (`assertRunsNowhereElse`). New tasks bring their ID along (`newId`), so a second attempt after a lost answer overwrites the first.
- **Device handoff never moves tasks on its own** (`hub_schedules` is in `HANDOFF_EXCLUDED_TABLES`): they stay on their computer and pause visibly (`waitsFor`)
  until the project is back. The handoff asks "Move the scheduled tasks along?" (`moveSchedules`); then `moveProjectSchedules` runs after the handoff.
  With both questions, the one about the tasks comes first and the warning about changes at the target last; its answer starts everything, and canceling either one moves
  nothing. In the window that's the checkbox or dialog, for the phone and the coordinator `question.ts` puts one card after the other into the project chat.
  Resting copies left by older versions, which copied them along, are dropped once the other computer reports the running one.
- An older version still sends `hub_schedules` in the handoff: the rows are ignored (`schemaGaps`), and the end of the handoff says how many tasks stay there.
- `schedule_create` takes `device`; if the project isn't on that computer it refuses and says where the task can run.
- Tests: `tests/schedule-devices.test.ts`, `tests/peers.test.ts`; two real instances: `scripts/check-schedule-devices.cjs`.
- Claude Code's own schedules (`CronCreate`, `CronList`, `CronDelete`, `ScheduleWakeup`) are blocked with the Leitstand MCP via
  `--disallowedTools` (`HARNESS_CRON_TOOLS` in `mcp/endpoint.ts`): they end with the process and would be invisible in
  Alraune. Thread and coordinator rules point to `schedule_create`.

## Open cleanup items

- `src/renderer/src/components/phase2/ModelEffortPicker.tsx` has been unused since f0f38e9 (replaced by `components/composer/HarnessPicker.tsx`). Deletion pending, waiting for Marcel's go-ahead.

## Artifacts of a project (src/renderer/src/views/project/)

- Threads tab: `ArtifactCarousel.tsx` shows the latest 8 artifacts as tiles to flip through (arrows, trackpad); the last tile
  "Show all" opens the page "All files › Artifacts" in the Context tab (`ArtifactList.tsx`, store `contextPage`), not the library:
  the library shows all projects, this list only the open one. Search, sorting, type filter and import are on that page.
- "New" = created in the last 7 days and never opened on this computer (local "recently opened" list, `lib/projectArtifacts.ts`).
- Check run: `scripts/check-project-artifacts.cjs`.

## 3D models

A 3D model is an artifact of kind `html` that carries everything in one page: viewer, finished mesh, technical drawing and the
source of the part (JavaScript for brepjs). `<meta name="alraune-model">` near the top tells it from other pages
(`src/shared/model3d.ts`; in the main process `isModelArtifact`). Versions, comments, sync, share links and the iPhone therefore work as
for any page, and none of them needs the CAD kernel. The page stays below 1.9 MB (sync limit 2 MB); if the mesh is too large it gets
coarser, which only affects the view.

- **Tools** (`src/main/mcp/model-tools.ts`, guide in `model-guide.ts`): `model_guide`, `model_check` (builds without saving),
  `model_create`, `model_update` (edits or whole source), `model_read`. Each build answers with sizes, volume, warnings and a
  picture. `artifact_update` and `artifact_declare` refuse models, so the source and the mesh cannot drift apart. A thread
  keeps one model unless `new_model` is set. The guide contains the limits (no weapons or parts of them).
  The rules of threads and of the project chat (`threads/manager.ts`, `coordinator/prompt.ts`) ask for a first rough version early and
  for no CAD library in the working folder; otherwise large tasks end up as scripts and files with no model in the app until the end.
- **Builder** (`src/main/cad/builder.ts`, code in `src/cad/run.ts`): the source comes from an agent or another member, so it never runs
  in the main process. Each build gets a hidden window with the OS sandbox, no preload, its own session without network,
  a strict CSP and 90 seconds. Its answer is untrusted and checked (`answer.ts`).
- **View** (`src/cad/viewer.ts`, three.js): rotate, standard views, section, measuring with snapping to circle centers, parts, drawing.
  `#lang=de` sets the language, `#thumb` shows only the part (thumbnails).
- **Try it** (`src/cad/try/`): scenes of the model in use, plain data in the page (`src/shared/model-scene.ts`): room, things, actions (push,
  place with the hand, move a lid, drawer or crank, drop). `model_scenes` checks them (`scene-schema.ts`), exchanges only the scenes of the saved page
  (`withExtras`, no new build) and answers with a film strip and a report of what fell, moved or overlaps. `model_update` keeps them.
  - Physics is our own (`physics.ts`: position based, points of one surface against the distance field of the other, `shapes.ts`),
    because ready-made engines with hollow shapes do not fit into a page of 1.9 MB. Things are rigid: no bending, no breaking.
    A clip therefore passes through its pipe while the hand moves it; for `move` the report names how deep a part goes into others.
    Walls thinner than the grid of the distance field get a finer grid (`meshField`), otherwise contents sink through them.
  - `move`: the way of a part is a function of its progress 0 … 1 (`movedPose`); button, hand and pointer (`pull`) only change the
    progress. If a free thing gets squeezed, the part goes back. `handle()` finds knob, bar or edge for the hand.
  - A thing consists of its bodies (`things.ts`) and its look (`things-view.ts`); both share origin and size, change them together.
    Rooms: `ROOM_SHAPES` and `rooms.ts`. Everything is drawn from code, there are no image or model files.
  - The scene has its own renderer, created when the tab is opened. At rest nothing is computed or drawn.
- **Load tests** (`src/cad/load/`, types in `src/shared/model-load.ts`): `model_loads` computes named cases, each becomes a tab.
  - Computed in the builder window (`alrauneLoads`, `all.ts`), never in the page: `run.ts` fills the part with up to 34,000 cubes (partly filled
    ones count partly), `solver.ts` solves the equilibrium (own code: conjugate gradients with multigrid). The page
    gets per point of a refined surface: share of the strength, movement, area (`MODEL_LOADS_ID`). `refine()` must give the same points
    in the computation and in the view, so change it only together with a new data format.
  - Linear: twice the load is twice the stress, therefore arrow and slider only scale. Not covered: buckling, fatigue,
    slipping, contact, print defects. The page always says that it is an estimate.
  - Prints: walls solid, inside weaker by infill, layers weaker across `up`. Material values (`MATERIALS`) are data sheets rounded down; the factors
    for warmth and lasting load are our own cautious assumptions.
  - `model_update` computes the cases again; cases whose areas no longer hit the part are removed and named to the agent.
  - `tests/cad-load.test.ts` compares with textbook formulas (stress within 8 %, bending within 6 %). Run it after every change to the solver.
- **Size sliders** (`src/cad/sizes.ts`, `src/main/cad/sizes.ts`): `param('Width', 60, { min, max, step, unit })` in the source declares a size;
  the build tries both ends of every slider and warns the agent. The sandboxed page cannot build, so it asks the app by `postMessage`
  (`useModelSizes`, only from the own iframe; without an answer, as in a share link, there are no sliders). Preview builds from the stored
  source with other numbers, clamped to the declared limits. "Apply" writes the numbers into the source and saves a version; load tests are
  computed again, their areas go along with the faces and holes they lie on (`src/shared/model-move.ts`).
- **Building instructions** (`src/cad/steps.ts`, data in `src/shared/model-steps.ts`): `model_steps` stores material, tools and steps in the page; each step
  names the parts it adds and the way they come from. `checkSteps` finds unknown, repeated and forgotten parts. `{Label}` or
  `{Label - 36}` in a text is computed from the sliders; for texts with plain numbers the tab warns once the sizes differ from those they were written for (`otherSizes`). The PDF export (`src/main/cad/instructions.ts`) adds them after the drawing, with one picture per step from the viewer.
- **Drawing** (`src/cad/drawing.ts`): A3, first-angle projection, with overall sizes, steps and wall thicknesses, hole positions (equal distances summed up,
  pitch circles), diameters and radii. `src/cad/dimensions.ts` decides what gets a number and keeps numbers apart; each size appears once. No tolerances.
  Patterns such as teeth and depths of blind holes in crowded views get no numbers.
- **Export** (`src/main/cad/models.ts`): STEP and the print files (3MF, STL) are built anew from the source, exact or with a fine mesh,
  not taken from the mesh in the page. Print files leave out parts marked `bought` and lay the others next to each other, turned by `print` (`onPlate`).
- **Bundles** (`cad.vite.ts`): `out/cad/` with builder, viewer and `occt-wasm.wasm`. The kernel (Open CASCADE, LGPL-2.1 with exception)
  stays a separate file outside the app archive (`asarUnpack`) so it can be replaced; do not inline it.
- Traps: `box({ at })` is the center, `cylinder({ at })` the center of the base. The kernel never returns a coarser mesh once
  a finer one exists, so mesh from coarse to fine.
- Check run: `scripts/check-models.cjs` (after `npx electron-vite build`).

## Library vs. the draft (docs/design/Library.dc.html)

- Adopted: title, search (title and content, with highlighting), tabs Recent/Artifacts/Chats/Scheduled tasks/Imported
  (only with content, "Recent" always), "Type ⌄", "New ⌄", source chips (agents with initials), tiles with preview.
- "Create something new": only real features (doc from template, import HTML/file, save link, scheduled task).
  (State at the time; today the tiles create slides, spreadsheet, design, data and whiteboard via a task to the harness.)
- Additionally: project filter, sorting, grid/list. Thumbnails under `<dataDir>/thumbs` (not carried along during device handoff,
  regenerated). HTML preview via iframe with `sandbox=""` (no scripts).

## Project tools (src/main/projects/, IPC in src/shared/api/project-tools.ts)

- **Project settings** (`components/project/ProjectSettingsDialog.tsx`): one dialog with navigation on the left (General,
  Notifications, Memory, Routing | Environment, Tools, Usage | Advanced); all project settings live
  there, the Context tab only points to it (tests/project-settings.test.ts checks reachability).
- **Notifications per project** (`notify-prefs.ts`, `projects.notify.get`/`projects.notify.set`): switches for "needs you",
  finished, failed, reminders; setting `notify.projects`, only deviations stored, evaluated in
  `threads/notify.ts`. Stays on the device (not carried along during device handoff); when a project is deleted the
  entry remains (harmless, nothing is reported without a project).
- **Moving a thread** (`move-thread.ts`, `threads.moveTargets`/`threads.move`): only if no run is active, the status
  is not running/queued and no card is open; both projects are local and not on another device; the target is a Git repo.
  Three cases: without its own worktree → reassign, and immediately a new own worktree in the target (never the project folder); **same repo** → `git worktree move` (reverted on a DB error)
  to `worktrees/<target>/<thread>`, branch and uncommitted changes stay; **different repo** → only without uncommitted
  changes and without own commits relative to the source project's HEAD, the old worktree remains (can be cleaned up as orphaned
  under storage), otherwise abort with a message. messages/decisions/routing_decisions/events (cost)/artifacts move with the thread
  (files stay in the source project's artifact folder, the path stays valid; device handoff carries them as `artifact-file`).
  Harness sessions are deleted (different working folder) – the next run gets the history as a summary.
  Project chat cards (thread_id NULL) stay in the source project; status line `thread.moved` in both chats.
- **Deleting a thread** (`threads/delete-thread.ts`, `threads.delete`; "···"/right-click on any thread in the thread list and any chat
  in the sidebar, title menu in the thread, always with confirmation): not if the chat or project is on another device, only for
  local projects. `threads.deletePreview` tells the confirmation whether the thread is still working and how many changed files of
  its own Git worktree aren't in the project yet; only what was confirmed is stopped and lost (`ThreadDeleteConfirmed`), otherwise
  deleting refuses. Worktree and `leitstand/*` branch are removed as with discarding, without a status line in the project chat.
  Gone are the thread, messages, checklist, cards, routing, harness sessions (CASCADE), events (cost) and tool images;
  artifacts stay in the library (thread_id NULL). The chat folder `<data>/scratch/<threadId>` goes to the trash
  (`shell.trashItem`). Sync deletes nothing on other devices; the `deleted_threads` table only ensures that
  `applyRecord` does not recreate the thread and messages from foreign logs here (not carried along during device handoff).
- **Deleting your own message** (`messages/delete.ts`, `messages.delete`; "···" in the hover bar, with confirmation): only
  `role = user`, not while writing, not if the project or chat is on another device. The row disappears
  from `messages`; the harness's or coordinator's session still knows the text. Event `message.deleted` (provisional
  lists), plus `thread.updated` or `chat.changed`; deletion marker `deleted_messages` as for threads.
- **Replying to selected text** (`components/SelectionReply.tsx`, `lib/quote.ts`): selecting text in a transcript (thread, project chat,
  incognito) opens a small reply field at the selection. Enter adds the reply as a card to the composer (`ComposerHandle.addReply`, several can be
  collected), ⌘Enter sends it right away; "Default" in the field's menu swaps the two (`PREF.replyDefault`, per device). Everything goes out as an
  ordinary message: per reply the selection as a Markdown quote (`> …`, max. 2000 characters) and the answer, the remaining text after `---`; there
  is no separate reference to the message. `UserText` shows quotes set apart. The field does not take the focus, so ⌘C still copies the selection.
- **Right-click menu** (`main/context-menu.ts`): native menu of the main window for web links (open, copy), images (copy, save), selected text and input
  fields; Electron has none by itself. Links within the app only offer their title. Components with their own menu (`useContextMenu`) cancel
  the browser event, so the native one does not appear there. Images, videos and file tiles in the chat do the same and ask for their own native
  menu (`files.menu`, `threads/file-menu.ts`): copy, save as, share (Mac only) and show in Finder, always with the file itself instead of the preview.
- **Links as tags** (`lib/links.ts`, `components/LinkTag.tsx`, `components/composer/LinkField.tsx`): web addresses (http/https) appear in the
  composer and in your own messages as a small tag with icon and short name (`claude.ai` artifact, `owner/repo#12`, otherwise host and path);
  the full address is in the tooltip. Nothing is fetched for it. The text stays plain text: sending, copying and drafts carry the full address.
  Pasted addresses become a tag at once, typed ones after the next space or when leaving the field; Backspace/Delete remove the whole tag.
  The composer is therefore no `textarea` but a `contenteditable` with its own undo; from outside it behaves like one (`LinkFieldHandle`).
- **Editing your own message** (`messages/edit.ts`, `messages.edit`; the pencil in the hover bar opens a field in place of the
  bubble with "Cancel"/"Save", Enter saves, Escape cancels): only `role = user`/`kind = text`, same locks as
  deleting. Only the visible text changes, tasks and attachments stay. The session cannot be rewound and
  no new run starts: `meta.edit` (first version, `noted`) goes along once as a hint on the next turn
  (`takeEditHints`, appended to `takeReactionHints`). The bar shows "· edited".
- **Pinned files** (`pins.ts`, table `project_pins`, carried along during device handoff): path relative to the project folder,
  validated via realpath (no symlink escape, not `.git`). `buildProjectContext` lists the paths (not the contents) as a section
  "Pinned files" – so the coordinator and threads see them.
- **Storage** (`storage.ts`, `projects.storage`): sizes via `du -sk` (separate process). Worktrees, artifacts, thumbnails,
  history (text volume of messages/events in the DB). Cleanup (`projects.cleanWorktrees`) only after confirmation, only folders under
  `worktrees/<projectId>/` that no thread uses, that git knows as a linked worktree, with a `leitstand/*` branch and without
  uncommitted/untracked files; `git worktree remove` without `--force`, the branch stays.
- **Connecting a harness** (`harness/binaries.ts`): custom CLI path per harness (setting `harness.binaryPaths`, this device only),
  preferred by `findBinary`. "Sign in in Terminal" only opens Terminal.app and puts the login command on the clipboard.

## Browser for testing (`src/main/browser/router.ts`)

Setting `browser.engine` (Settings › Permissions): `builtin` (default, a separate Electron window per thread),
`chrome-profile` (own test Chrome: Chrome for Testing, a separate program with its own Dock icon, never the
installed Google Chrome; `chrome-for-testing.ts` downloads it on demand from the official CfT endpoints into
`userData/chrome-for-testing`, only from `storage.googleapis.com/chrome-for-testing-public/`, MD5 from `x-goog-hash` verified,
without redirects, aborted after 30 s of stalling. Profile `userData/test-chrome-profile`, started via
`--remote-debugging-pipe`, without `--use-mock-keychain` – CfT uses its own keychain entry "Chromium Safe
Storage". Quit after `browser.testChromeIdleMinutes` (default 10) without a browser tool, when the setting changes
and when Alraune quits, if necessary via `kill` in `process 'exit'`. The old `userData/chrome-profile` remains) or `chrome-user` (the user's running
Chrome: through the Alraune extension if it is connected, see "Control through the extension"; otherwise Chrome 144+ with the port from
`DevToolsActivePort` in the default profile folder, WebSocket, and Chrome asks for consent on every new connection). Its own CDP binding without
dependencies (`cdp.ts`). Alraune opens a separate tab per window key: by default in the background in the frontmost
Chrome window (`Target.createTarget` with `background`, without stealing focus; a new one if no window is open), start address
`about:blank#alraune-<random>` – that is how the extension recognizes the tab and puts only it into the "Alraune" group (one
group per window; the whole window only with `chromeOwnWindow`). The extension keeps the mapping identifier → tab ID only
in memory: after reloading the extension, already open agent tabs are no longer grouped. Bridge protocol 2;
extensions with protocol 1 get no `chromeWindowId` for tabs (they would group the whole window).
Setting `browser.chromeWindowPerThread` = a separate window per thread. Background tabs get
`Emulation.setFocusEmulationEnabled` and `Page.setWebLifecycleState active`. Alraune never touches other tabs (no
target discovery); on quit it only closes its own tabs.

Tabs no longer needed are closed (`tab-cleanup.ts`, every minute and after thread changes, both Chrome modes, not the
built-in browser): right away once the thread is resolved or deleted or the project archived; after 10 minutes without a
browser tool if the thread rests, after 60 if it waits for the user (`needs_you`, setup chats for connectors). The tab of a
working thread stays, as does one with a browser tool still running (permission card) and – through the extension – the
selected tab of a window. One-time website permissions expire with the tab.

Rule for threads (`own-browser-rule.ts`, in thread and coordinator instructions): browser work via the
Alraune browser tools, not "Claude in Chrome"; own automation only on request and never with the installed
Google Chrome. Claude Code starts in threads and for the coordinator with `--no-chrome`.

- Projects with "Network: deny" always run in the built-in browser: WebSocket, service worker and WebRTC bypass
  the Chrome tab's Fetch. If a project switches to "deny", the router closes its Chrome tabs.
- Changing the setting closes all open browser windows and tabs.
- Protection rules in the Chrome driver: main page via `Fetch.requestPaused` (blocked with `Aborted`, the old page stays),
  scripts in `Page.createIsolatedWorld`, new windows are attached while waiting, closed and – if allowed – opened in
  their own tab. Downloads and permissions: denied globally in the own profile; in the user's Chrome,
  responses with an attachment are aborted, and only the user can answer permission prompts.
- Chrome with its own profile starts with `--no-startup-window`: no empty start window, only the threads' windows.

### Watching (`src/main/browser/overlay.ts`)

Setting `browser.overlay` (on by default, "Show cursor and status"): service.ts places a
status bar ("Alraune is controlling this tab – <thread>" + step) in the page before every step and lets a cursor glide
to the element before a click/typing (250–600 ms); on a click the arrow presses in briefly. Nothing else is drawn, in particular no frame around the element. The same path in all drivers: script in the isolated world,
host `<alraune-overlay>` on `<html>` with a closed shadow root, `pointer-events: none`. Not in the snapshot
(which reads `body`), hidden before the screenshot for the agent. After a navigation the next step
inserts it again. Errors in the overlay never make a tool fail; off = no scripts, no waiting time. The page can see the
host in the DOM (but not inside it).
If the window gets narrower or the page is scrolled, the cursor moves with the element. An overlay left over from an older version (tab was open during an update) is replaced on the next step.

### Chrome extension (`extensions/chrome`, `src/main/browser/extension-bridge.ts`)

Optional, Alraune doesn't need it. Manifest V3 with only `debugger`, `sidePanel`, `tabGroups`, `tabs`, `nativeMessaging` – no
host permissions, no content scripts; only Alraune paints pages (overlay on top, never twice). Shows, for each thread
using the browser, a card in the side panel (step, history, thumbnails, stop, "Show window",
message to the thread), puts agent tabs into the blue "Alraune" tab group, counts working agents on the icon.
Fixed extension ID via `key` in the manifest (`ALRAUNE_EXTENSION_ID`).

Path: extension ⇄ Native Messaging ⇄ host program (`extensions/native-host/alraune-bridge-host.cjs`, runs with
the app's `ELECTRON_RUN_AS_NODE`) ⇄ Unix socket in the data folder (folder 0700, socket 0600) ⇄ Alraune. No TCP port. First
authentication: the host sends `auth` with a nonce, Alraune answers with HMAC(token, nonce), then `hello` with the host's HMAC over
Alraune's nonce – the token from `extension-bridge.json` (0600) never goes over the wire (older hosts: `hello` with the token);
otherwise Alraune disconnects. The extension never sees the token. `hello.location` (from the copy's `alraune-location.json`) indicates
an extension from an old data folder. Popup (`popup.js`, 340 px): status pill, one row per working agent with
tile with the agent's initials, step and stop; clicking opens the side panel at
that thread (`sidepanel.html#<key>`). "Open Alraune" via `alraune://open`. Toolbar icon without a tile, light
or dark according to the system (set by popup/side panel). Images of all states: `scripts/shoot-extension-popup.cjs`. Chrome only starts the host for `allowed_origins` = this ID. Only
`stop` (like the stop button, plus closing the window), `focus` and `message` (like a user message, only to
threads with a browser run) are allowed. The data source is `live.ts` (service.ts reports every step; window ID via
`Browser.getWindowForTarget`, Chrome modes only). Setup only happens on click (Settings → Permissions → Browser for tests →
Chrome extension): host + launch script into the data folder, host manifest into the Alraune test Chrome and into every
installed Chromium browser (Chrome including channels, Chromium, Edge, Brave, Vivaldi, Arc; `native-host-targets.ts`),
extension into `<data folder>/chrome-extension` for loading in developer mode. After that every start silently refreshes all of this
(`refreshNativeHost`: app moved, update, data folder migration). Windows: manifest in the data folder, registry keys
under HKCU, `.bat` as the launch script, named pipe instead of a socket. `allowed_origins` additionally accepts a store ID
(`ALRAUNE_STORE_EXTENSION_ID`). What is tested and what is missing for the Web Store: `docs/DISTRIBUTING-EXTENSIONS.md`.
Test instances never write into real browsers. Check run: `scripts/check-chrome-extension.cjs` (Chrome for Testing, own profile).

#### Control through the extension (`extensions/chrome/control.js`)

For `chrome-user` the driver runs its CDP connection through the bridge (`openControl()` in `extension-bridge.ts`, messages
`control` and `cdp`, protocol 3) and the extension passes it on with `chrome.debugger`. The permission is granted once when
the extension is loaded, so Chrome does not ask on every connection; while a tab is controlled, Chrome shows a bar at the top.
"Cancel" there gives the tab back to the user, and the agent is told once not to open it again without asking.

- The extension only controls tabs it created for Alraune, only the domains Page, Runtime, Fetch, Input and Emulation
  plus `Target.setAutoAttach`. Browser-level commands are answered with `chrome.tabs`/`chrome.windows`.
- When the connection ends without Alraune having closed its tabs (crash, restart), the extension closes them itself. After
  "Cancel" the tab belongs to the user and stays.
- Large messages (screenshots) are split into parts because of the size limit of the bridge.
- New windows of a page: `chrome.debugger` does not attach to them before they load. `SAME_TAB_SCRIPT` therefore opens them in the
  same tab, where the Fetch check applies. What still gets through (e.g. from a cross-origin iframe) is closed right away,
  but its first request may already have gone out.
- Only Google Chrome is controlled, no other browser with the extension and not the test Chrome. With
  several Chrome profiles the one that connected last is used.
- If the extension is missing or older than protocol 3, the driver uses remote debugging as before (after waiting up to 4 s).

## Desk buddy (`src/main/buddy/`, `buddy/`)

A small ESP32-S3 display on the USB cable or in the home network. `buddy/README.md` (build, flash, limits) and `buddy/PROTOCOL.md` describe the device side.

- `port.ts` finds the device (ioreg, read-only) and opens its port without a native module; `protocol.ts` and `session.ts` do handshake,
  pairing and signed messages; `service.ts` keeps the display up to date and carries out input; `ipc.ts` passes in what needs Electron.
- Off by default (`buddy.enabled`). Unpaired, a port is only opened after the click on "Pair"; paired, only that serial number.
- `wireless.ts`: without a cable the app listens and the device calls, over TLS with a secret from the pairing key (ECDHE-PSK, private IPv4
  addresses only). Off by default (`buddy.wireless`), pairing only with the cable. `service.ts` keeps both ways apart (`Line`): only
  the one that is connected gets content and is listened to, and the cable wins.
- Wi-Fi passwords only pass through (`buddy.wifiJoin`): not stored, not logged, not in events.
- `cards.ts` decides what may be answered. It only restricts: plain commands from a fixed list (once or deny) and choice cards that are
  shown unchanged and mention nothing sensitive. New kinds of cards are "confirm on the Mac" without further work.
- Answers go through `answerDecision`, but only while a run waits (`isWaitedFor`) and the card is still the one shown (fingerprint).
- Spoken tasks go through `sendChat(…, VIA_BUDDY)`; in such a turn the coordinator can neither apply nor discard (`isBuddyTurn`).
- The dictation helper and the local model take audio from stdin for this (`--stdin-audio`, `WorkerConfig.stdinAudio`).
- Not in `REMOTE_CHANNELS`: phone and other computers cannot pair or switch it on.

## Simulator: iPhone and Android (`src/main/simulator/`)

Tab "Simulator" next to the chat (`src/renderer/src/components/simulator/`) plus the tools `sim_*` for threads, only
for projects on this computer. iPhone (macOS only) needs Xcode, an iOS runtime and the helper program Baguette (Homebrew, Apache 2.0),
Android (macOS, Windows, Linux) the Android SDK with an emulator and one virtual phone. If something is missing, the tab shows the setup
steps per platform. The app installs nothing itself. On Windows and Linux threads get the tools only if an SDK is there.

- `driver.ts` is the contract. `combined-driver.ts` sends every call to the platform of the device (`avd:…` = Android) and keeps the
  other platform usable when one cannot be read (`unread`: its runs started here are then not forgotten). Tests replace it with
  `setSimulatorDriver()`.
- `ios-driver.ts`: `xcrun simctl` for devices and apps, `baguette` as a child process for picture, input and element tree. No open port.
- `android-driver.ts`, see "Android" below.
- **Never send Baguette's `scroll`** (it restarts the home screen) **or `type`** (assumes a US keyboard): scrolling is a finger
  drag, text goes through `paste`.
- **Ownership**: one device per thread, one thread per device; opening, shutting down and cleaning up run in one queue. The app
  shuts down only runs it has started itself. A run is identified by pid and start time of the device's `launchd_sim`, on Android by the
  announcement of the emulator (see below)
  (`DriverDevice.boot`): a device restarted elsewhere is a different run and no longer ours. The driver compares the run again
  right before every shutdown, also at quit; if it is unknown, nothing is shut down. After 30 minutes without use a device is
  released, about 5 minutes after its release it is shut down (also after a crash, the runs are kept in the settings). Devices started
  elsewhere are never picked by themselves and only released. At most one running device per 8 GB of memory.
- **Permission**: a card per project and device (`simulator_device_grants`, revocable in the project settings), none if `simulators`
  is `allow` (`simAllowed`), checked again on every call. For a run started elsewhere the card always comes and offers only "once", also when the user has opened the device in
  the tab. `sim_run` and `sim_open_url` also go through `requestPermission`; after every card the step checks that session and run
  are still the same. If the network is denied, the tools are off. The agent never types into password fields and never reads them
  out; while the cursor is in one, it can only tap described
  elements in the upper half of the upright screen, because the on-screen keyboard is not in the tree and may cover the rest (a swipe
  that names only a direction stays possible: its path is fixed and cannot be aimed at a key).
  Not enforced: a thread that calls `xcrun simctl`, `adb` or `gradlew installDebug` in the shell bypasses the card; there the shell permissions apply.
- **Picture**: H.264 (avcC) over the channel `leitstand:sim`, only to the window that watches, never over the event bus.
  `decoder.ts` decodes with WebCodecs onto a canvas. The stream stops when the tab closes or the window is hidden or covered.
- Picture, elements and input stay in portrait axes; the view turns the whole device and leads the pointer back (`geometry.ts`).
- **Android** (`android-sdk.ts`, `adb.ts`, `scrcpy.ts`, `uiautomator.ts`, Electron part in `android-tools.ts`):
  - SDK: `ANDROID_HOME`, `ANDROID_SDK_ROOT` (in the packaged app also from the login shell, `login-env.ts`), then the usual folder of the
    system. Virtual phones are read from the `.ini` files of the
    AVD folder; watches, TVs and cars are left out. The id contains a hash of the folder's creation, so a device created again under the
    same name does not inherit a permission.
  - Run: the emulator announces itself in `avd/running/pid_*.ini`; pid plus its token (only hashed) identify the run. Two runs of the same
    AVD are ambiguous and count as started elsewhere. Shutdown is `adb -s emulator-N emu kill` after comparing the run and the name of the
    device again. Of two announcements for one port only the newer counts. A run that goes on while its device cannot be read stays ours.
  - Commands speak the adb protocol directly with the server on 127.0.0.1 (never `adb kill-server`, no version conflict with Android
    Studio) and always name one `emulator-N`. Real phones on the cable never appear. Everything that reaches the shell of the device is
    quoted; `content:`, `intent:` and `file:` addresses are refused.
  - The emulator runs without a window and always starts cold (`-no-snapshot`), so Android Studio's quick boot state stays untouched. An
    app installed here can therefore be missing after a quick boot in Studio.
  - Picture and input: the unmodified server of scrcpy (Apache 2.0, fixed version, `build/android/`, SHA-256 checked before every
    transfer). One connection per device, closed 30 s after the last use. Points are dp in portrait axes.
  - Elements: `uiautomator dump` (1–4 s). The content of password fields is dropped while reading; for the field with the
    cursor `dumpsys input_method` decides as well, because a password made visible is an ordinary text for uiautomator. (Visible and
    without the cursor, or in an app that then declares an ordinary text field, it cannot be told apart.) While the picture keeps moving there is no tree: points then work as long as the device
    says that the cursor is in no password field. The on-screen keyboard is not in the tree.
  - iPhone app: the device only sends H.264. A hidden window (`src/preload/sim-jpeg.ts`, a page of its own because WebCodecs needs a
    secure context) turns a second, smaller stream into JPEGs, only while a phone is watching. The frame is drawn by the phone itself.
  - App switcher, Back and Home are key events; there is no "Repair input", no Xcode notice.
- **iPhone app** (`simulator/remote.ts`, channels `remote.sim.*`): the `sim.*` channels of the tab stay closed to remote control. The
  phone gets fewer things: no text from the Mac's clipboard, no saved files (a photo travels as data), no titles of other threads,
  only listed keys and buttons. It opens devices that are off or that this app has started; one started elsewhere only as exactly the
  run the thread already shows on the Mac. No repeat of the agent's permission: the user operates it, the agent still needs its card.
  - Picture: `remote.sim.ticket` gives an address `/leitstand/sim/<token>/` that works once, for 30 s and only for the Tailscale node
    that asked; besides the artifact preview the only path without the `x-leitstand` header (WebView). Answer: JPEGs as
    `multipart/x-mixed-replace` from a stream of its own (iPhone: Baguette with `PREVIEW_ARGS`, half size; Android: scrcpy with `PHONE_VIDEO`; at most 12 per second), so the tab on the Mac
    keeps its full picture. Not H.264, because WebCodecs only exists on secure pages (https) and single JPEGs can be left out when the network
    is slow. Measured with an iPhone: about 0 KB/s at rest, 250–350 KB/s while scrolling.
  - It ends when the view closes or the app goes to the background, at the latest 25 s after the last `remote.sim.alive`, within a second
    when remote control is turned off, and when the device is released. Every `alive` also checks the run: Baguette keeps streaming the last
    picture when a device is ended elsewhere.
  - Input only counts while that phone is watching this thread. Requests go one after another and are never repeated; a finger the Mac
    has not heard of for 2 s is lifted.
