# Alraune

<img src="build/brand/konrad-icon-dark.png" width="96" alt="Alraune">

(formerly "Leitstand"; internally and in the repo name it is still partly called that. Since 2026-12-21 the data folder is named "Alraune" – see docs/BRANDING.md)

A desktop app for macOS, Windows and Linux that orchestrates coding agents: a coordinator runs your projects, splits work into threads and runs each
thread with the right harness (Claude Code, Codex, Gemini CLI, OpenCode, Grok) – every thread in its own Git worktree, locally,
in Docker or over SSH on another machine.

**Languages:** the app is available in English and German. English is the default; switch the language under
Settings → General.

## Requirements

- macOS on Apple Silicon, Windows 10/11 (x64) or Linux (x64); for development a current Node with npm (developed with Node 26).
- At least one of these CLIs installed and signed in: `claude`, `codex`, `gemini`, `opencode` or `grok` (Grok Build by xAI:
  `curl -fsSL https://x.ai/cli/install.sh | bash`, then `grok login`; without Alraune tools and connectors, see docs/ARCHITECTURE.md).
  Alraune never signs in on its own; signing in stays with each CLI ("Connect" → "Sign in in Terminal …" only opens the CLI's
  login command in a terminal). If a CLI is not on the usual path, connect it under
  Settings → Harnesses via "Connect" → "Choose path to CLI".
- Optional: `gh` for pull requests, Docker for container locations, Tailscale for handing off between devices.

## Getting started

Development:

```bash
npm install
npm run dev
```

Build the app (unsigned, for your own machine only):

```bash
npm run dist:dir
```

The app is then at `dist/mac-arm64/Alraune.app`. Because it is not signed, open it the first time with
right-click → Open. `npm run dist:mac` additionally builds a DMG.

Data lives in `~/Library/Application Support/Alraune/data` (SQLite; formerly `leitstand`, copied on the first start of the new version, the old folder is kept as a backup). A second, separate instance, for example for
testing or for device handoff on a single machine:

```bash
LEITSTAND_DATA_DIR=/tmp/leitstand-b LEITSTAND_DEVICE_NAME=TestDevice npm run dev
```

## Usage

- **First start:** a short four-step setup checks the CLIs and creates the first project from a
  folder.
- **Project chat:** you describe what should happen; the coordinator plans, creates threads and picks a harness and model
  for each thread according to the routing rules. It asks you via cards when it needs you.
- **Threads:** each thread works in its own worktree. Status, progress, cost and summary are shown
  on its card; inside the thread there are follow-up messages, stop and resume, and a terminal in the worktree.
- **Reviewing changes:** view the diff per thread, then apply it (squash or merge, conflicts are detected
  beforehand), discard it or open it as a pull request. While a thread is still running, these actions are locked.
- **Project tools:** move threads to another project or delete them (chats in the sidebar via "···"),
  pin files as context, view and clean up worktree disk usage.
- **Library:** thread artifacts with preview, search, filters, renaming, versions and import. Comment pins on
  designs, HTML pages, Markdown and PDF are collected and sent to the chat. Download as HTML, ZIP, PDF, PNG (1× or 2×),
  or a whole project as ZIP from the project menu.
- **Docs:** Markdown documents per project with preview, comments and versions; ←/→ pages between docs.
- **Connectors and permissions:** MCP servers are only read from the CLI configurations and enabled per project;
  tool, website and app permissions are granted via cards. Under "Sources" you can add plugins, skills and connectors from
  marketplaces (including private ones), with a preview before adding; connectors run through the app's bridge, secrets
  never appear in harness configurations.
- **Locations:** projects can run locally, in a Docker container or over SSH on another machine. Checking a location
  cleans up leftovers of aborted runs; containers of deleted projects can be removed after confirmation.
- **Browser for testing:** threads test web apps only through Alraune's own browser tools, never in your own Google Chrome
  (Claude Code runs in threads with `--no-chrome`). Either in the built-in browser or in "Chrome with Alraune profile"
  (Chrome for Testing with its own profile, downloaded on demand). Each thread gets a tab there in the
  "Alraune" group without stealing focus; "Separate window per thread" can be enabled.
- **Chrome extension:** Settings → Browser for testing → Chrome extension → "Set up connection", then load the
  folder shown as an unpacked extension in `chrome://extensions`. The popup shows which agent is currently working in the
  browser, with a stop button; the side panel shows steps and a summary. Works in Chrome, Edge, Brave,
  Vivaldi, Arc and Chromium; details in `docs/DISTRIBUTING-EXTENSIONS.md`.
- **Data migration:** on first start, `~/Library/Application Support/leitstand` is copied to `…/Alraune` and
  verified; the old folder is kept as a backup with `ALRAUNE-UMZUG.txt`. Afterwards remove the Chrome extension once
  and load it from the new folder (Settings warns as long as the old copy is running).
- **Incognito chat:** the ghost at the top right of the home screen. The chat lives only in memory: no entries in the
  database or sidebar, no sync, no device handoff, no project memory, no routing entries. The
  harness runs read-only (no write tools, no commands, no connectors, skills or hooks) in its own empty
  folder; attachments are off. When you leave (new chat, "New", leaving the home screen, closing the window or app),
  Alraune deletes the session files the CLI created and the folder; after a crash on the next start (list of
  open IDs in `incognito-pending.json`, without content). Available with Claude Code and Codex. Gemini CLI still loads
  MCP servers and hooks from its own configuration in read-only mode, this is unverified for Grok, and OpenCode keeps history in a
  database – these three will follow later. Limits: Codex additionally maintains its own SQLite directories
  (`~/.codex/state_5.sqlite` and others) that Alraune does not touch; Claude Code creates an entry in `~/.claude.json` with
  the folder path and settings (no content). The providers' own storage policies apply on their side.
- **Offline:** the sidebar says so and what still works; run errors name the missing connection first.
- **Shortcuts:** ⌘K search and commands, ⌘N new thread (in a project), ⇧⌘N new project, ⌘1–⌘9 pinned projects,
  ⌘\ sidebar, ⌘. right panel, ⌘, settings, ⌘/ all shortcuts.

## Checks

```bash
npm run typecheck
npm test
npm run build
```

## Encryption status: not externally audited

Sharing and sync are end-to-end encrypted (libsodium: XChaCha20-Poly1305, X25519, Ed25519, Argon2id for
link passwords). The sync server sees ciphertext, sizes, timestamps and who shares with whom – no content, project or
thread names. Design, threat model and all known limits are in `docs/CRYPTO.md`.

To be honest about it:

- **Nobody outside the project has reviewed the protocol or the code.** There is no audit, no formal
  analysis and no review by cryptographers. Only what our own tests cover is verified: test vectors, round trips,
  tampering (reordered, truncated, modified entries), a malicious server in end-to-end tests, server permissions
  against SQLite and Postgres, plus internal security reviews with their findings in `docs/CRYPTO.md`.
- **Only established building blocks are used** (libsodium via `libsodium-wrappers-sumo`, `shamir-secret-sharing`) – no
  home-made cryptography. How they fit together (key distribution, rotation, emergency access, author signatures) is
  our own code, however, and therefore the most likely source of bugs.
- **For confidential data:** only use it once an external audit exists, or only with a self-hosted
  server and people you trust. Compare safety codes before sharing.
- The app is unsigned; there is no signature to verify that a downloaded build is genuine.

Found a vulnerability? Please do not open a public issue; report it privately, see [`SECURITY.md`](SECURITY.md).

## Known limitations

- **Unsigned:** no signature, no notarization, no auto-update (prepared in `docs/PACKAGING.md`,
  requires an Apple Developer account).
- **Windows and Linux** (x64) are built too, but are less tested than macOS: unsigned (Windows SmartScreen warns
  on first start), no dictation and app control, shortcuts use Ctrl instead of ⌘. Details in `docs/PACKAGING.md`.
- **SSH locations:** MCP tunnels and live output over SSH have not been tested with a real harness; pull requests over SSH
  are deliberately disabled.
- **After a restart**, running threads show "Stopped" and can be resumed; the hint about this is missing
  when the sidebar is collapsed.
- **Moved threads:** the card in the source chat still shows "preparing" afterwards.
- **"Sign in in Terminal …"** always uses the CLI on the default path, not a custom CLI path.
- **Helper commits** made when applying changes are not GPG-signed.
- **Deleted projects** leave their worktrees behind.
- Cloud sessions and a phone view are not built; the sync service has to be self-hosted (`server/README.md`).

What is verified for real, only by tests, or not at all: `docs/VERIFIED.md`.

Architecture and rules: `docs/ARCHITECTURE.md`. Plan: `docs/plan.txt`. Design draft: `docs/design/`.

## Self-host or Alraune Cloud

Sharing, sync and organizations run through the sync server in `server/`. You can self-host it for free
(instructions in `server/README.md`) or use the hosted service Alraune Cloud, which funds the project. Both use
the same open code; subscription tiers and limits only apply to the hosted service.

## Contributing

Issues and pull requests are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) explains how: sign off commits with
`git commit -s`, and for changes to the server additionally agree to the [CLA](CLA.md). The
[Code of Conduct](CODE_OF_CONDUCT.md) applies.

## License

| Part | License |
|---|---|
| Desktop app, `packages/protocol`, `mobile/`, docs | [Apache 2.0](LICENSE) |
| Sync server `server/` | [AGPL 3.0](server/LICENSE) |

Notices for bundled third-party software: [`NOTICE`](NOTICE) and the generated `THIRD_PARTY_NOTICES.md`
(`node scripts/third-party-notices.cjs`). The licenses cover the code, not the name and logo: see
[`TRADEMARKS.md`](TRADEMARKS.md). Alraune is an independent project and is not affiliated with any of the connected providers.
