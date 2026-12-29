# What is actually verified

Status: December 19, 2026 (build `dist/neu41`; sharing, cloud and storage sections as of the cloud round). Three levels, so nobody mistakes a test line for a real
run:

- **Real** – seen running ourselves: in the packaged app or in a test instance (own data folder, `LEITSTAND_TEST=1`)
  by clicking or via Playwright, or against a real target (CLI, container, machine, network service).
- **Test only** – covered by automated tests (`npm test`, vitest under Electron's Node), but not clicked through in the app
  or not run against the real counterpart.
- **Open** – neither: assumed or deliberately not built.

Baseline for every level: typecheck without errors, app and server tests (SQLite and Postgres) green (the skipped ones are the live tests that need a real target via an
environment variable), `electron-vite build` clean, first-start check of the packaged app.

## Harnesses

| Area | Real | Test only | Open |
|---|---|---|---|
| Claude Code | Runs with haiku: thread, follow-up message, stop/resume, MCP tools, connector via the bridge (code word from a stdio server in the worktree) | Parser for all stream events, limit, retry, offline message | Bridge progress and back channel (GET) with a real harness |
| Codex | Runs with gpt-5.6-luna (low effort), also in a Docker container | Parser, sandbox mapping of permissions | – |
| Gemini CLI, OpenCode | – | Adapter, parser, permission mapping | real run (logins missing, the user does this themselves) |
| Grok | one run with the app tools, created an artifact via MCP | Adapter, `--plugin-dir` | `artifact_update`, native plugins via `--plugin-dir`, connectors |
| Grok in the incognito chat | Real CLI 1.0.100 with the adapter's arguments against a local stand-in for model and account server, throwaway HOME with dummy MCP servers, hooks, plugins, skills and rules (`grok-isolation-real.test.ts`, on request): nothing loaded, not on the follow-up message either; without isolation everything is loaded; once by hand: an expired made-up sign-in is refreshed into the file behind `GROK_AUTH_PATH` | Selection, own HOME, cleanup (`incognito.test.ts`), arguments and environment (`harness-grok.test.ts`) | run with a real model and a real xAI account |
| User's own MCP servers (Gemini CLI, OpenCode, Grok) | Test instance with a test HOME: Settings → Harnesses shows each harness's own servers (name, kind) | Dry run of the real adapters against the fake harness with a test HOME: Gemini sees user, extension, system and Alraune servers (before only Alraune: `--allowed-mcp-server-names` removed), OpenCode global + project configuration plus `OPENCODE_CONFIG_CONTENT`, Grok `~/.grok/config.toml` plus plugin; broken files | Loading behavior of the real CLIs only read from bundle/binary, not seen in a real run; Grok tools of own servers under `dontAsk` without "always allow"; Gemini extensions not shown in the display |
| Several accounts (Claude Code, Codex) | Test instance with the fake harness on Linux: add and sign in a Claude Code account, two accounts in Settings, limit on one, "Continue with" the other, account in the picker, project settings, usage; the real CLIs (Claude Code 2.1.355, Codex 0.179.0) continue the same session from another account folder against a local fake API | Resolution (project, thread, default), environment, links, removal, limits per account (`harness-accounts.test.ts`) | two real sign-ins side by side, macOS keychain entries per account, switching with real runs, Codex accounts in the window, Windows |
| Messages during a run | Test instance with the fake harness (Claude mode, scene "steps"): message during the run, display "Arrives after the current step" → "Delivered" | Claude input stream against the fake harness (delivery during the run, separate turn, CLI without acknowledgment, cost increment, fallback for an older CLI without input stream options with `FAKE_HARNESS_OLD_CLI=1`), manager: interrupt after the tool step, display for OpenCode without an open step "after the end" with switch, run without `inject` "after the end", at the end, stop with a waiting message, ordering, redelivery of unacknowledged ones, interrupt immediately after the `result` instead of waiting for the process to end (also behind a second turn), Codex web search with step end; mutation probes | real runs: Claude Code with `--replay-user-messages` and a message in the middle of a tool step, a real older Claude CLI over SSH/Docker (wording of the error message only assumed: Commander "unknown option"), OpenCode abort after the step, real Codex abort after the step (SIGINT → `turn/interrupt`, then `exec resume`), Claude Code: interrupt after the `result` with the real CLI; Gemini/Grok deliberately at the end |
| Coordinator | three parallel threads via the coordinator in the packaged app, stop/resume, restart in the middle of a run; own follow-up after a finished thread in a test instance with the fake harness (short message plus thread reference in the project chat) – before the origin rule; not looked at again in a test instance since; choice between new and running thread and a change in the middle of the work with the real Claude Code on a Mac (sonnet/haiku, 23 of 24 over three runs, the threads mostly stand-ins; `coordinator-routing-live.test.ts`, on request) | Tools (also `thread_stop`/`thread_resume` only when stopped/failed with a row, coordinator message and note/`thread_rename`, `thread_message` with delivery status), routing rules, own follow-up: bundling, throttling, kill switch, loop protection, coordinator runs only (origin), only discard carried-over completion notices, failed thread, model choice as a word fragment, no `--effort` for Haiku, cost in the project total (fake clock, substitute adapter, mutation probes) | Gemini, OpenCode and Grok as coordinator, automatic switch at the limit; own follow-up with a real harness (quality of the short message, model choice haiku/flash, `--strict-mcp-config` without `--mcp-config` with real Claude Code, whether Haiku accepts `--effort`); delivery display under coordinator messages not seen in the window; normal coordinator turns not in the cost overview |
| Status reactions (👀 → ✅) | – | 👀 on handoff, ✅ only when all threads are finished, failed/stopped removes 👀, handing off again turns ✅ back into 👀, `message_unreact` only own ones, a forgotten 👀 in the thread is removed at the end of the run (`tests/reactions-status.test.ts`) | not seen in the window; whether real models only react to "Thanks" instead of replying |

## Locations

| Area | Real | Test only | Open |
|---|---|---|---|
| Docker | Create container without pull, check, fake CLI run with stop, terminal; cleanup of old run folders (busybox image); a foreign container is not removed; orphaned containers appear with a confirmation | – | the "Remove" click itself in the UI; automatically removing containers when deleting a project |
| SSH | Check, create folder, fake CLI run against the Mac mini; "Changes" tab: diff and apply on the target (Mac mini) | Boot script, signals | MCP tunnel (`ssh -R`) and live output with a real harness; "Save as artifact" on the target by click; PR over SSH is deliberately disabled |
| Device handoff (Tailscale) | MacBook ↔ Mac mini there and back, only differences the second time, abort in the middle of a handoff | what was added since: skills, plugins, connector definitions without credentials, chats without a project, protocol v5 | Coordinator turn after a handoff it started itself |
| Projects of the other computer | – | Two instances on one Linux computer with a stand-in for Tailscale and the harness: lists, chat, thread, artifact, chat without a project, bringing a project over (`scripts/check-peers.cjs`) | Two real Macs, videos, applying changes from the other computer |

## Library, docs, designs

| Area | Real | Test only | Open |
|---|---|---|---|
| Comment pins | Design boards, simple HTML pages, Markdown (pin moves with the text block), PDF with pdf.js (3 pages, JPX image, non-embedded font); whiteboard in the test instance: pins placed on a sticky note, shape, area and empty space, sticky note dragged (pin already moves while dragging), area resized by its handle (pin stays at 75 %/75 %), sticky note deleted (pin dimmed at the last position), comments unchanged throughout; design board dragged (pin moves along) and shrunk | Anchor check (`page:N`, `block:N`), text to the harness; element anchors `<id>@rx,ry` (derivation, scaling, deleted, older pins), sync between two devices: element moved by Bob → pin moved along for Alice and Bob, comment unchanged | Pin does not move along: pins on design boards at elements in the HTML (`data-ls-id` is stored, but the position is not derived from it), HTML page pins (absolute px, only the element's text; reflow shifts them); resizing a sticky note via text (height grows, the stored frame doesn't) – the pin only scales with the stored size; after a restart a pin on a deleted element sits at the position where it was placed; very large PDFs (100+ pages), JBIG2/CJK PDFs |
| Downloads | HTML, ZIP, PDF, PNG 1× (1280 px) and 2× (2560 px), design board 2×, whole project as ZIP via the project menu | missing files are listed under "Missing" in the README, name collisions | PNG 2× on a non-Retina screen (possibly upscaled); projects close to 200 MB |
| Docs | Editor, preview, comments, ←/→ pages between docs | – | ⌘W/⌘Q saving; ←/→ takes horizontal scrolling away from the preview |
| Versions, artifacts in the transcript | Display, compare, thumbnails | – | real run "show me an alternative" |

## Extensions

| Area | Real | Test only | Open |
|---|---|---|---|
| Marketplaces and sources | official marketplace over https (316 plugins), `anthropics/skills` (skill taken over) | private marketplace via a local Git repo, npm, archive and command sources, "Access denied" | real private GitHub repo, SSH marketplace, background interval, npm package via the app |
| Connectors | stdio and HTTP in Claude threads; OAuth (discovery, DCR, PKCE, refresh) against our own test provider with a Claude and a Codex thread; origin verified/unverified in the list | Registry sync, origin line for registry and import, bridge: progress only to the requesting call, list-changed via GET | real OAuth provider with a confidential client, Docker catalog connectors, OAuth for SSE, sampling via the bridge |
| Skills, plugins, pills | Skills in Claude threads, inserting plugin pills via "/" | Permissions per level | Sending with a plugin pill to a real harness; commands from plugins for other harnesses |

## Around the app

| Area | Real | Test only | Open |
|---|---|---|---|
| First start, all views | empty data folder, setup, first project, all menus and dialogs in light and dark (packaged app) | – | – |
| Offline | sidebar notice on and off (network switched off in the test instance) | threads that lose the connection wait and continue by themselves, also after sleep (substitute harness, simulated sleep) | real closed lid, real Wi-Fi off, VPN, captive portal; the coordinator's own reply is not repeated |
| Dictation | UI with injected data; local model with synthetic German speech full of English terms | process limits, cutting long recordings, term corrections, model download | real microphone, speech pauses with a real voice |
| iPhone simulator | Own test devices (iOS 27.2, Baguette 0.6.0) in the test instance: picture, touch, pinch, ⌘V, side buttons, photo; a Claude thread built the iPhone app, started and described it; permission card, device restarted elsewhere while the card was open (nothing happens), device started elsewhere stays on at idle and quit, shutdown and opening at the same time, starting and error display | Cleanup order, wrong or ended runs, no tapping behind the keyboard while a password field is active | the password rule with a real model, iOS 26, other Baguette versions, iPad, Macs without Xcode |
| Android emulator | Own virtual Pixel (Android 17, emulator 37.3, SDK without Android Studio) on a Mac: start from off, picture, touch, keyboard, umlauts, all four orientations, Back, recent apps, photo, video, element picker; a Claude thread built an Expo app, installed it, went through it and described it, and was refused a password field; a password made visible in the Wi-Fi settings stays hidden from the element tree; a running stopwatch (no tree) is recognized, and the iPhone app gets its picture back each time; iPhone and Android in two threads at once; an emulator started elsewhere stays on at release and quit, an own one is recognized after a crash and off after quit; setup page without a virtual phone; in the iPhone app (simulator): picture, tap, text, Back, recent apps, rotate, photo | SDK, devices and runs on Windows and Linux, protocols, quoting, half element trees, password fields, a platform that cannot be read, a Mac without Xcode, leftovers of a crashed emulator | Windows and Linux for real, a Mac without Xcode for real, a recording that is still running at quit (is lost), a visible password in React Native (it then reports an ordinary text field), Android Studio next to it, tablets and foldables, Android before 17, x86 images, a phone on the cable at the same time |
| iPhone simulator in the iPhone app | The app in one simulator (iOS 27.2) operates a second one through the test instance: start a device, live picture, tap, scroll, text with umlaut, delete, Home, rotate, photo, agent hint, permission card, light and dark, together with the tab on the Mac; the stream ends in the background, with a frozen app and when remote control is turned off, and comes back; messages for a device ended elsewhere, a Mac that cannot be reached and a missing helper program; no button with an older Alraune on the Mac | Access only for the node that asked, one-time addresses, sanitized input, foreign devices, slow network leaves pictures out, lifted finger | a real iPhone, pinch, the mobile network, a Mac without Xcode |
| Signing, notarization, auto-update | – | – | requires an Apple Developer account |

## Sharing and sync (phase 1)

| Area | Real | Test only | Open |
|---|---|---|---|
| Sync server | Docker image as non-root, healthy, sign-in via curl, start against Postgres; bundle without the repo | 14 server tests each on SQLite and Postgres (permissions, feed, pairing, limits, WebSocket) | TLS behind a reverse proxy, real email delivery, multiple instances |
| Settings → Storage & key | Test instance: Local only → own server → code → 24 words → confirmation → project switched on → still connected after restart; light, dark, narrow | – | hosted cloud (disabled), PDF printing not looked at |
| Sync between two devices | – | three test devices via a real server process: pairing, restore with words, both directions, no duplicates, server DB without plaintext, words stored nowhere, back to Local only keeps everything | two running app instances against each other by click; pairing via QR with a camera |
| Cryptography | – | test vectors, envelopes, pairing, safety code | **not externally audited** |

## Sharing with people, organizations, links

Real here means: two or three app test instances (`LEITSTAND_TEST=1`, fake harness, own data folders) against our
own sync server, clicked via Playwright and checked on screenshots.

| Area | Real | Test only | Open |
|---|---|---|---|
| Organization, invitation, safety code | create, invite, accept, compare code → keys after ~0.5 s, remove member | permissions, roles, key rotation after removal (server tests each on SQLite/Postgres) | notice for the removed person that sync has stopped |
| Moving a project into an organization | moved, visible to the member; org members only readable in the share dialog | private versions deleted on the server, only with a completely own history | – |
| Emergency access | set up 3 parts, restore with 2 parts and with 24 words (typing help) | identity signed by the owner, replaced ones revoked, keys never overwritten | – |
| Account recovery (24 words) | fresh instance, "no old device anymore", project comes along | – | – |
| Company account (OIDC) | against a local test OIDC service, typing the code | cancel also on the server, expiry, restart, domain list | real provider (Entra, Google, Okta) |
| Read links | create, change expiry, web view in the browser, "Import from link", "Open in Alraune" (event triggered in the test instance) | expiry 410, password, paths shortened, imported content counts as external | `alraune://` via the real macOS package |
| Attached files | progress, cancel, retry, placeholder, quota error, subscription page with storage (throttled connection) | encrypted in chunks, checksum, MinIO end-to-end (once for real against MinIO) | AWS S3 and other S3 providers |
| Simultaneous editing | doc, design, whiteboard in two instances; "currently editing" display, merging, notice for the same element | Yjs model, compaction, two engines against a real server | selection in the board editor is lost after merging |
| Images from tools | local test MCP server with the fake harness, image in the transcript | formats Claude, Codex, OpenCode, Grok; Gemini delivers no images; cleanup when deleting a project | real CLI runs with image tools |

| Design files during collaborative editing | image and logo from Alice's design visible to Bob, "currently editing" notice | end-to-end via the server and via "Storage only", server/folder sees no plaintext pattern | an open board only loads an arrived image the next time it is opened |
| Removed member | notice "No longer shared", "Keep as my own project" | removal via the space list and via 404, re-adding | dark rendering of the notice |
| Board selection after reload | Bob inserts an element at the top, Alice's paragraph stays selected | identifier, path, text; deleted element | deferral while typing in the window |
| Read links with docs and designs | web view in the browser (doc, design, board scaled down, image embedded, 360 px) | board scripts do not run (counter-check without sandbox runs) | picker in the app's share dialog not seen in the window |
| Permissions per artifact | Bob "Read only" on the doc, "Comment only" on the design, saving rejected | server rejects locked and unmarked identifiers (403), a forged mark is discarded | – |
| Syncing comments | Two instances against our own server, everything by click: create in a doc, design and whiteboard (Alice), reply (Bob), edit, resolve, delete (Alice) – state checked on Bob's side each time; Bob with "Comment only" on the whiteboard places his own pin; Markdown and PDF with a pin displayed for Bob | End-to-end against a real server: author, resolved, edit/delete, "Read only" → 403, forgeries discarded; "Storage only"; whiteboard pins (canvas, element anchor), Markdown/HTML/PDF including pins and the way back, "Read only" on a page and whiteboard, a page does not overwrite a foreign artifact | Sharing and permissions prepared via calls; pins on Markdown/PDF created via calls (display seen for Bob, not clicked); changes to pages only in tests; the "Comment" role for the whole project only in the server test |

## Alraune Cloud (local)

Real here means: the Compose cloud profile (sync server in hosted mode, Postgres, MinIO, Mailpit, Caddy with local TLS) on
this machine, three app test instances and Chromium via Playwright, emails from Mailpit. None of it is online, except where a
row says so.

| Area | Real | Test only | Open |
|---|---|---|---|
| New customer | cloud chosen in the app, code from Mailpit, key, Free tier | – | real domain, real email delivery |
| Payment | Free → Pro yearly via the mock (invoice €60), Team with 3 seats → 4 seats, cancellation at period end; Stripe sandbox (2026-12-29, `test/billing-stripe-sandbox.test.ts`, local server, real API and webhooks): Team with 2 seats bought with a test card, seats 3 → 2 → 3, cancel and undo, end, Pro yearly as a returning customer, failed payment → grace period, portal links with own configuration; on cloud.alraune.work one sandbox purchase (Team, 2 seats) arrived by webhook on 2026-12-20 | grace period expiry, read-only above the limit, webhook signature and duplicates, events of other products in the same Stripe account are ignored; switch script `stripe-mode.sh` rehearsed with a throwaway Postgres | a real live purchase and a webhook sent by Stripe in live mode (live since 2026-12-29: objects created, checkout page opened with the right price and without VAT and then expired unpaid, webhook reached with a self-signed event, objects of the other products compared before and after); portal pages not clicked through; VAT via Stripe Tax; database backups |
| Second device, sharing, organization | by click in three app instances, screenshots checked: set up cloud (code from Mailpit typed, word check); pairing via both UIs (paste text, same code, "Code matches" + "approve") → project on the laptop, device list updates; share dialog to Bob (safety code, role Edit) → Bob compares the same code under "Shared with me" and opens the project; Bob books Team via the subscription page (mock "Pay" in Chromium), founds "Werkstatt Bob", inviting with 1 seat rejected with a notice about seats, 3 seats via the subscription page (price preview), invitation by email, Dora accepts in the app (code already compared → keys immediately); as a member moving is disabled with a notice, after the role "Manage" Dora moves a project into the organization via the share dialog | – | project creation itself via IPC (folder dialog); copy button not clicked (clipboard), text pasted |
| Account pages on the web | handoff from the app, invoices, export as ZIP, delete page with blockers; passkey with a virtual authenticator | magic link single-use, cookie scope, CSRF, passkey forgeries, deletion only affects your own account | real passkey (Touch ID, phone) |
| Deleting an account with a grace period | page via Playwright against a local server (schedule, "scheduled" view, undo, 375 px without horizontal scrolling); all three emails (scheduled, undone, deleted) arrived via SMTP in Mailpit and were read; test instance with a local server as cloud: message with date under Storage & keys, subscription and devices shown as "locked" instead of an error, "Manage account" opens /konto, after "Undo deletion" (Chromium) the app syncs again | lock for app/live/cookie routes, undo, expiry with a controlled clock deletes only due accounts including blobs, blockers, 0 days = immediately (SQLite and Postgres); app: message, live 4403, throttled sync, resumption | notice not seen in the packaged app; email delivery via a real provider |
| Version compatibility, limits | – | app too old 426, server too old, rate limits, file size per tier, /healthz, /readyz | – |

The detailed version with a commit per item is kept on the project page in the vault; this file is the excerpt for the repo.

## Storage only (without a server)

Real here means: app test instances (test mode, fake harness, own data folders) clicked via Playwright and checked on
screenshots – via local folders, a local MinIO container (S3) and, for the migration, a local
sync server. Content (message, doc, design) partly created via app calls instead of typing; setup, pairing,
words, S3 form, migration and emptying were clicked.

| Area | Real | Test only | Open |
|---|---|---|---|
| Folder setup | Storage only → choose folder (test instance without dialog) → key → word check → project on; folder also as a typed path | – | real folder dialog |
| Pairing | B: "Pair with another device", text pasted on A, same code on both, approved → project on B | wrong words, modified text | – |
| Three devices | C with the 24 words (swapped words rejected: "do not match"), doc line from C arrives at A and B; device list with three entries | – | – |
| Sync there and back | message, doc line, design with image (hero.png, same checksum) from A to B; doc line, message, board rename from B to A | simultaneous changes across three engines, 300 KB attachment | – |
| Long offline | B quit, on A 110 changes in 110 passes (snapshot written at 100, segments stay because B/C have not read them yet), B starts and has everything | compaction with cleanup, a new device only reads snapshot + rest | cleanup and "snapshot only" not seen in the app (C was quit and held on to the segments – as intended) |
| Conflict copy, half-written file | Dropbox copy ("… (conflicted copy …)") in the own folder and a " 2" copy in a foreign folder: app intact, copies removed in each device's own folder; half-written segment: nothing taken over, no error, taken over after completion; modified segment: notice "Data in storage has been modified or is damaged" in Settings, gone after repair | iCloud placeholders, tampering, rollback | notice for half-written data only after 15 min (not waited for) |
| S3 | form in the app against a MinIO container: wrong key → clear message (SignatureDoesNotMatch), correct → key, pairing B, message and design with image there, message back | the same scenarios against MinIO (end-to-end test with `ALRAUNE_TEST_S3`) | AWS S3, R2, Backblaze, Hetzner |
| Migration storage ↔ storage | A and B: folder → Local only → S3 (form), project switches on at the new location, B paired again, doc line from B arrives; "Empty old storage" with confirmation → old folder empty | storage → local → new folder | direct switch without "Local only" not offered (notice in the app) |
| Migration server ↔ storage | S3 → own server (local, code from the server log) → project on there, notice offers emptying the old bucket; server → Local only → folder (path typed) → project on, "Everything stays at the old location" | – | emptying an old server not offered (as intended); the new location gets new 24 words |
| iCloud Drive, Dropbox | – | – | **not verified**: behavior of real clients (placeholders, conflict copies, delay) only simulated |
| WebDAV | – | – | deliberately not built: listing needs PROPFIND with XML responses, whether a PUT replaces atomically depends on the server (the storage interface requires it), plus form, types, credentials and another container – not a small step. A mounted WebDAV drive (Finder, Nextcloud client) works as a folder, unverified |

Findings from these runs, fixed and covered by a test (mutation probe: the test fails without the fix):

- A new device lost messages when it read the log of one device before the log of the device that brings the project (C read B before
  A): entries without a project were discarded and the read position moved on. Now they are parked and replayed later; simulated in the app with
  A's folder "not yet arrived", C then has all messages.
- A device that had only chosen a foreign storage (key missing) was offered **Empty old storage** after "Local only"
  and would have deleted the other devices' data. Now only offered for a storage in which the device
  was registered; cross-checked in the app.
- Several devices with the same computer name could not be told apart in the device list and notices; now shown with the end
  of the identifier.

## Walkthrough as a user (interplay, December 19, 2026)

Real here means: three or four app test instances (test mode, fake harness, own data folders, the test instance's
account name overridden) clicked via Playwright and checked on screenshots – against a local sync server
(SQLite, codes in the log) and, for the subscription, a second, hosted server with a payment mock and a Mailpit container.
Project, doc, design and comment created via app calls; views, dialogs, keyboard and widths clicked.

| Area | Real | Test only | Open |
|---|---|---|---|
| "Shared with me" | empty state without an account (path to Storage & keys), list for Bert with sender and code status, count in the sidebar, opening the shared project; light, dark, 1000 and 1600 px | – | – |
| Share icon on projects | four test instances against a local sync server, screenshots in light and dark checked: sidebar ("Recent") and project list show a muted people icon for shared projects, a building icon for organization projects, nothing for local ones; tooltips "Shared with bob@…, carol@… and dave@…", "Shared by alice@… · also with …", "Organization "Beispiel GmbH"" | tooltip text and shortening ("… and 2 more"), mapping space → project (private, I share, shared with me, organization, alone), cache: one fetch for all rows, members only refreshed when the member count/version changes (`share-badge.test.ts`) | "Pinned" only in code (same row), screenshots only with content up to three people; org tooltip with member count only in tests; projects without an account without an icon only checked via `share.badges` = empty |
| A thread's completion notice | test instance with the fake harness, thread title with Markdown: message in the project chat ""Revise home page" is done." without bold and asterisks (light, dark) | Markdown from the title and notification text, splitting off the header old/new, old stored messages are quietly rewritten, error variant (`notice-text.test.ts`) | system notification (macOS) not seen – test instances show none; the thread title itself (thread list, header) still shows Markdown from the title raw |
| Share button | the same button (icon, "Share" as name and tooltip) in the project header, thread header, design/artifact page and now also in docs (it was missing there before) | – | label only shown as an icon depending on width (as intended) |
| Settings for storage, subscription, organization | same rows as the other sections (title on the left, content on the right, button rows right-aligned), subscription without an account/own server/Free in test mode, organization without an account/without the Team tier/created, Storage only with a folder | – | – |
| Settings as a dialog | like the project settings (navigation on the left, header with section title and close), up to 1100 px × 80 % of the window height; all nine sections clicked through at 1000 px (dialog 952 × 640) and 1600 px (1100 px wide), light and dark; long sections (permissions, subscription, organization, storage, keyboard shortcuts) scroll inside the content, the navigation stays; narrow (zoom 130 %, 769 px CSS width) the navigation becomes a horizontal bar, and the selected section scrolls into view. Opening: ⌘, (event in the page), menu "Settings…" (menu item triggered via script), command palette, account menu → Usage, "Shared with me" → Storage & keys, organization without an account → storage; ⌘, with the dialog open stays in the section; "Open Harnesses & subscriptions" closes the dialog and switches the view. On top: confirmation "Sign out?" (Tab stays inside, Escape only closes it – before, Escape did not close confirmations at all) and "Devices" (Escape only closes Devices, the second Escape closes Settings, focus back on the trigger); subscription with the Team tier booked (payment mock) | sections and jump targets (`settings-sections.test.ts`), Escape precedence (`focus-trap.test.ts`) | a real ⌘, key press via the macOS menu (Playwright only reaches the page); jump from the permission notice of the decision card, "Settings → Organization" in the share dialog, "Organization" in moving a project and the subscription notice in the share error not clicked individually (same call as the verified ones); windows narrower than 1000 px do not exist (minimum width), the bar only appears with zoom |
| Error messages | wrong server address: plain text with a hint, selection and address stay; S3 form against a MinIO container in the test instance: wrong secret key, unknown access key ID, wrong bucket, unreachable address – plain text below the form each time (stays), success leads on to the key; clock +25 min (`LEITSTAND_TEST_CLOCK_OFFSET_MS`): connecting and sync work without a message; MinIO paused during sync: "Sync failed – the storage is currently unreachable" | server without its own message (proxy), unreachable server, S3 wrong key/unreachable/all codes: without status code and technical code, with the form's wording; raw file system messages when connecting a folder | message "Clock differs too much" never seen (the app adjusts to the storage's clock, as intended); wrong credentials only after connecting (during sync) not seen in the app; a paused (not stopped) storage takes about 90 s until the message (30 s per request) |
| Keyboard | share dialog: focus starts in the dialog, Tab stays inside, Escape closes, focus back on "Share"; project menu via arrow keys, Escape; focus ring visible | Tab trap (`focus-trap.test.ts`) | Enter in confirmations only seen in code (the confirm button has focus) |
| Clickability | all visible buttons of the checked views via script (center hits the element): only the disabled "Forward" arrow and message actions that only appear on hover drop out; doc at 1000 px: "Preview" was covered by the comments – fixed | – | – |

## Threads like claude.ai (handoff from the project chat)

Real here means: test instance (`LEITSTAND_TEST=1`, own data folder) with the fake harness in the scene
`coordinator-route` (`scripts/fake-harness/claude`: as coordinator it calls `thread_start`/`thread_list`/`thread_message`
with `user_words` via the real Leitstand MCP server), operated via Playwright, screenshots checked. No real
model: whether Claude Code, Codex & co. really set the `user_words` parameter and sensibly distribute topics across threads has
**not** been verified – real runs are pending.

| Area | Real | Test only | Open |
|---|---|---|---|
| Row below the user message | "New thread "Check login" started"; a message with two topics shows "Handed off to thread "Check login"" and "New thread "Write docs" started"; clicking opens the thread alongside | mapping to the turn's latest user message, one row per thread, "started" stays, turn without handoff without a row, queued messages, call outside a turn (`thread-routing.test.ts`, substitute adapter calls the real tools) | dark theme not looked at; thread moved to another project → the row opens it there (only in code, as with the thread card) |
| Marking in the thread | task and follow-up task on the right with "from the coordinator", "Your words" expands the user's words; a direct user message without marking | `meta.userWords` for `thread_start`/`thread_message`, no words without `user_words`, the coordinator never writes as the user | – |
| Coordinator knows about direct thread messages | the user writes in the thread "Check login"; the next coordinator turn sees the hint (the fake coordinator reports "Hint seen: directly in thread "Check login"") | sentence with title, identifier, first sentence in the `<hinweise>` block, no history, no attachment path, coordinator messages report nothing, `wake: false` | whether a real model makes good use of the hint |
| Sync/sharing | – | `routedThreads`/`userWords` do not go into the record, a received update keeps them (deliberately local) | not looked at on a second device (the row is missing there, like the thread card) |
| Deleting a chat or thread (thread list and sidebar "···", right-click, title menu) | – | data gone, artifact stays, chat folder moved to the trash, lock for another device, running work and open changes only go when confirmed, worktree and branch removed, sync does not recreate the chat (`thread-delete.test.ts`); thread list, menu and confirmation clicked through in the app (`scripts/check-delete-thread.cjs`, Linux) | on other devices the chat deliberately remains |
| Deleting your own message ("···" in the hover bar) | – | only your own messages, others stay, lock for another device, sync does not recreate it (`thread-delete.test.ts`); typecheck | not clicked through in the app; harness/coordinator keep the text in their session |
| Editing your own message in place (pencil) | – | only your own text changes, tasks and attachments stay, notice to the agent exactly once (`thread-delete.test.ts`); typecheck | field not clicked through in the app; no new run after saving |
| Replying to selected text | Test instance with the fake harness (Linux): selecting in a chat and in the project chat opens the field, Enter adds a card, two cards plus text go out as one message, Ctrl+Enter sends at once, menu and changing the default, Esc closes only the menu | quotes, several replies, attachments behind them, display split (`quote.test.ts`) | dictation in the field, incognito chat and scrolling with the field open not clicked through |
| Links as tags | Test instance with the fake harness (Linux, `scripts/check-link-tags.cjs`): typing, pasting, arrow keys, clicks, deleting, undo/redo, line breaks, copy/cut, "/" list, IME, long text, sending, copying the sent message | detection, short names, unchanged text (`links.test.ts`) | macOS: dictation, dead keys and spelling corrections not tried on a real Mac |

## Sync robustness

Real here means: app test instances (test mode, fake harness, own data folders) against a local sync server
(SQLite), controlled and hard-killed via Playwright, screenshots checked; data created beforehand via script (3,003
messages in 61 threads, two attachments of 20 MB each). Test only: `tests/sync-robust-e2e.test.ts` against the real
server process (SQLite and Postgres) and "Storage only" (folder), plus a separate sync process that the test kills with
SIGKILL. Large volumes: `tests/sync-large-e2e.test.ts`, only with `ALRAUNE_TEST_LARGE=1`.

| Area | Real | Test only | Open |
|---|---|---|---|
| App hard-killed | SIGKILL after the first uploaded chunk and again after 200 of 3,062 entries on the server; after the restart everything is uploaded, each file exactly once, "Last synced" without a message | sync process killed via SIGKILL during upload (attachments, message batches) and during download; the recipient has all 2,004 messages exactly once, attachments with the same checksum, no `.teil` leftovers; "Storage only": abort after the first segment, same device, 3,001 messages, no warning; abort exactly between the manifest and the device's own state | abort while writing the database itself (SQLite secures this with WAL, not specifically verified) |
| Server restart | server hard-killed: "Server unreachable" (yellow dot, no jargon), reconnected without a click after the restart (0.3–0.5 s) | abort in the middle of an upload, calm message, complete afterwards; live channel: increasing backoff (2 s to 60 s), catches up after reconnecting, no endless retries after a rejected sign-in; SQLite and Postgres | Postgres container itself restarted (only the server process) |
| Clock is wrong | device B with +3 days (test switch `LEITSTAND_TEST_CLOCK_OFFSET_MS`): B's rename arrives at A, then A's later rename at B | B −2 days, C +3 days via the server: every later rename wins everywhere; "Storage only" −2 days; company-account sign-in at +1 h no premature "expired", real expiry with a hint about the clock; emergency access at +2 h; S3 learns the clock from `RequestTimeTooSkewed` | real system clock changed (deliberately not); TLS certificates with a very wrong clock |
| Disk full | test switch `LEITSTAND_TEST_DISK_FULL` (attachment folder): message "There is no space left on the device – please free up storage; sync will continue on its own afterwards" fully legible, messages there, attachment waits as `.teil`; after freeing up "Sync now" → attachment done | SQLite limit (`max_page_count`) in the middle of fetching: message, database intact, complete afterwards; ENOSPC on an attachment: waits instead of "failed"; folder storage full: message, no temp files, continues | real full disk (deliberately not filled); design files fail silently when copied to the cache and are retried later |
| Very large project | – | 300 threads, 20,003 messages, three attachments of 29 MB each shared with another person: upload 2.0–5.1 s, sharing 1.3–6.2 s, receipt 4.1–6.2 s, sync without changes 0.15–0.3 s; record progress for Alice and Bob rises to the total, updates never closer than 250 ms; peak memory of the test process (both devices) 0.9–1.2 GB RSS, heap at most 166 MB; 20,304 entries on the server; attachment progress rises visibly (SQLite/folder, SQLite/MinIO, Postgres/MinIO) | files over 30 MB in this large volume (individually see "Attachments/large files") |
| Attachments/large files | – (not clicked through in the app) | No fixed app limit anymore (formerly 30 MB): 40 MB is attached (copy, same checksum), stored as data without a path in 4 MB chunks and synced to the second device (real server process, SQLite; Postgres with `ALRAUNE_TEST_PG`). With `ALRAUNE_TEST_HUGE=1` 250 MB there and back, same checksum: server/SQLite up 1.4 s RSS +126 MB, down 1.1 s +61 MB; server/Postgres up 1.8 s +109 MB, down 1.4 s +57 MB; "Storage only"/folder up 1.4 s +65 MB, down 0.8 s +81 MB; heap after GC 17–19 MB each (nothing is retained). Counter-check 1 GB and 3 GB (server/SQLite): peak +300 and +517 MB, heap after GC 17–18 MB. Hosted: Free rejects 101 MB at announcement, the app shows "The file is larger than your subscription allows (up to 100 MB per file). Larger files are available under Settings → Subscription."; exactly 100 MB goes through (the tier counts plaintext) | pasting/dragging large files and the message in the overview not seen in the app; large files against MinIO/S3 not run; memory of the server process not measured (holds one chunk per request); storage per account when self-hosted (`QUOTA_BYTES`) now unlimited by default, when set the app reports "Storage on the server is full" without referring to the subscription (test only); technical limit 10,000 chunks (a bit over 40 GB per file), rate at most 3,000 chunks per account per 10 min (about 12 GB); other display/tool limits (preview, tool images, library, design images, side files) in SHARING.md "Limits"; images in designs stay at 30 MB per file (designs' own limit) |
| Progress for many records | two or three test instances against the local sync server (SQLite), project with 60 threads and 6,000 messages via script: during upload a circle on the project row ("Uploading – 3,400 of 6,061 entries"), on the recipient after sharing a circle on "Large project" (3,000 or 3,500 → 6,061 of 6,061, about 1.4 s) and the row under Settings → Sync; the circle stays while hovering | threshold (200 entries or 2 s), throttling (at most four updates per second, an empty one at the end), counting against a real server (total from the server = entries on the server, steps up to it), receiving a shared project alongside own entries, "Storage only" (folder) when writing and reading, no second run during the silent reload; measurement 20,003 messages alternating old/new: no measurable difference | the circle's tooltip only read as an attribute (receipt was over before it appeared); "Storage only" progress not seen in the app; Postgres for `count=1` only in the server tests |

Findings from these runs, fixed and covered by a test (mutation probe: the test fails without the fix):

- Hard abort after the last chunk of an attachment, before renaming: on restart the file was extended to full 4 MB chunks,
  the checksum did not match, and the attachment was permanently "failed". Now never beyond the file size.
- Clock behind: your own renames counted as older for the others and were discarded; clock ahead: the device then
  discarded the others' changes for days (timestamps more than 5 minutes ahead were clamped to "now" by the recipient).
  Now timestamps always increase per record, also via "Storage only".
- Company-account sign-in aborted immediately with "expired" when the clock was ahead; emergency access failed with more than
  5 minutes of deviation with "Proof expired"; S3 reported "Check credentials" with a wrong clock. Now via the clock
  of the server or the storage.
- Full disk: attachments ended up permanently "failed" (raw ENOSPC text), a full database and a full
  storage folder showed "Server unreachable or data does not match" or "Storage unreachable", and half-written temp files
  were left in the folder. Now a clear message, the attachment waits, the folder stays clean.
- "Storage only": an abort between the manifest and the device's own state made the device register as a new device on the next start
  (second entry in the device list). Now it recognizes its manifest again.
- Live channel: after a server restart, missed changes only arrived with the per-minute sync; with a rejected sign-in it reconnected every
  10 s. Now it catches up when reconnecting, with increasing backoff and no endless retries after a rejection.
- Messages in Settings were cut off ("… please S…"); messages now wrap.
