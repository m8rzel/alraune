# Packaging as a macOS, Windows and Linux app

## Building locally

```bash
npm run dist:dir   # dist/mac-arm64/Alraune.app, fast, for trying it out
npm run dist:mac   # additionally dist/Alraune-<version>-arm64.dmg
```

A local build is **not signed** (only electron-builder's ad-hoc signature) and not notarized.
On the Mac that built it, it opens via right-click → Open; on another Mac, Gatekeeper blocks it. Official releases
are signed and notarized in CI (see below).

When launched from the Finder, the app adopts the login shell's PATH (`src/main/index.ts`, `adoptLoginShellPath`)
so that `claude`, `codex`, `gemini` and `opencode` are found.

Data lives in `~/Library/Application Support/Alraune/data` (can be overridden with `LEITSTAND_DATA_DIR`). Up to 0.1.x the folder was called `leitstand`; on the first start of the new version it is copied and verified, and the old one is kept as a backup (`src/main/user-data-migration.ts`).

## Signing, notarization and auto-update

Official macOS builds are signed with the Developer ID "Marcel Wiskow (Z3N7DRAYU2)" and notarized by Apple in CI
(`.github/workflows/release-mac.yml`, job `mac`). The certificate and the App Store Connect API key live only in the CI
secrets (`MAC_CERT_P12`, `MAC_CERT_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`), never in the
repo. Without these secrets the workflow still builds, but the DMG stays unsigned.

**Auto-update:** CI uploads `updates/latest-mac.yml`, the ZIP and its blockmap to the Hetzner bucket (`publish` in
`electron-builder.yml`, upload in `release-mac.yml`, latest-mac.yml last); Windows and the AppImage get
`updates/latest.yml` and `updates/latest-linux.yml`. The app (`src/main/updater.ts`, electron-updater) checks 5 s after
start and every 30 minutes and downloads in the background. If an update has been downloaded within the first 3 minutes
after start and no thread is running, it restarts immediately; otherwise the sidebar (bottom left) and Settings → General
show "Restart", and at the latest it is installed on quit. Versions up to 0.1.16 could not update themselves and must be
installed once by hand from the DMG. Nobody cleans up old ZIPs under `updates/` yet.
The app reads the feed from `https://alraune.work/updates`; the website passes it through from the bucket. Versions up to
0.1.77 read the bucket directly, so `updates/` there must stay public.

## Dictation (native helper)

The microphone in the composer uses a small Swift helper (`native/dictation/main.swift`) with macOS speech recognition
(`SFSpeechRecognizer`, on-device when available; no key needed). `npm run build:native` builds it into
`build/native/leitstand-dictation`; `dist:dir`/`dist:mac` do that themselves and place it in `Contents/Resources/bin/`.

- Two recognizers, chosen under Settings → General → Dictation: the macOS recognition (default) and a local model, NVIDIA Parakeet
  TDT 0.6B v3 (CC BY 4.0, 25 languages, recognizes mixed languages) through `sherpa-onnx-node`. The model is not in the app: it is
  downloaded on request (490 MB, 670 MB unpacked, fixed SHA-256 in `src/main/dictation/model.ts`) into `<data folder>/dictation-model`.
  With it, `out/main/dictation-worker.js` runs as its own process, starts the helper with `--capture` (recording only) and recognizes.
- Technical terms, project names and the user's own words go to both recognizers as a list; typical mishearings are replaced
  afterwards (`src/shared/dictation-terms.ts`).
- The helper runs as a child process of Alraune. macOS therefore attributes the microphone and speech recognition permission to the
  app; its Info.plist needs `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription`
  (`mac.extendInfo`). If they are missing, macOS kills the helper with SIGABRT – this also happens when launched from a terminal or
  from `npm run dev` (Electron.app has no speech recognition usage description). So test dictation in the packaged app.
- `com.apple.security.device.audio-input` is in `build/entitlements.mac.plist`. As long as `identity: null` applies,
  electron-builder does not sign (only the linker's ad-hoc signature, without hardened runtime), so the entitlement has no effect
  and is not needed. With a Developer ID and hardened runtime it is mandatory, otherwise the microphone stays silent.
- Permission denied: System Settings → Privacy & Security → Microphone or Speech Recognition → Alraune.
- `leitstand-dictation --probe` shows the permission status, without a dialog and without recording.

## Windows and Linux

Since December 2026 the same workflow (`.github/workflows/release-mac.yml`, name "App Build") builds Windows (x64) and Linux (x64)
alongside the Mac app on every push to main, with the same version number. Both jobs run on our
own Linux runner (netcup) in the build image `electronuserland/builder:wine`; GitHub-hosted runners are not needed.

| File in the bucket | What |
| --- | --- |
| `latest/Alraune-x64-setup.exe` | Windows installer (NSIS, per user, no admin rights) |
| `latest/Alraune-x86_64.AppImage` | Linux, runs on almost any distribution, updates itself |
| `latest/Alraune-amd64.deb` | Debian/Ubuntu (`sudo apt install ./Alraune-amd64.deb`), updated by installing the new .deb |
| `updates/latest.yml`, `updates/latest-linux.yml` | Auto-update for Windows and AppImage |

`releases.json` additionally lists `downloads` for every version with all platforms (`macos-arm64`, `windows-x64`,
`linux-x64-appimage`, `linux-x64-deb`); `latest.downloads[].stableUrl` is the stable link. The existing fields (`url`,
`size`, `sha256`, `signed`) remain those of the Mac DMG. The list is written in the `manifest` job as soon as the Mac app is
uploaded; if Windows or Linux fails, the version still appears, just without those downloads.

**GitHub releases:** the last step of the `manifest` job creates a release with the tag `v<version>` for every published
version (`scripts/release/github-release.mjs`): the changes from `releases.json`, plus size, SHA-256 and a link for each file. The
files stay in the bucket, all links go through `https://alraune.work/download/<file>`. Apart from old bucket links, existing
releases are never changed, so notes can be edited by hand on GitHub. If versions
are missing, `node scripts/release/github-release.mjs releases.json --all` adds them (`--dry-run` only prints the notes;
needs `GITHUB_TOKEN` and `GITHUB_REPOSITORY`).

**Native modules without a Windows machine:** better-sqlite3 ships prebuilt N-API binaries for all platforms, node-pty
for Windows and macOS. Only node-pty for Linux is built in the job (against the Node headers; N-API also runs in Electron that way).
`electron-builder.yml` packs only the matching binary for each platform.

Building locally:

```bash
npm run dist:linux   # dist/Alraune-<version>-x86_64.AppImage and -amd64.deb (on Linux)
npm run dist:win     # dist/Alraune-<version>-x64-setup.exe (on Windows, or on Linux with Wine)
```

What is different on Windows and Linux:

- **Unsigned.** Windows SmartScreen warns on first start ("More info" → "Run anyway"). The
  Windows auto-update does not check a signature without `publisherName` and works anyway.
- **Window:** system frame and buttons, the menu bar appears with Alt. Shortcuts use Ctrl instead of ⌘
  (`src/renderer/src/lib/shortcuts.ts`); the Windows key is left to the system.
- **CLIs:** also searched in `%APPDATA%\npm` and `%USERPROFILE%\.local\bin`, with the extensions .exe, .cmd, .bat.
  Alraune starts npm shims (`codex.cmd`, `gemini.cmd`) directly with node instead of via cmd.exe (`launchable` in
  `src/main/harness/util.ts`). On Linux, as on the Mac, the app adopts the login shell's PATH.
- **Terminal in a thread:** Windows PowerShell; on Linux the login shell (`$SHELL`, otherwise bash).
- **Mac only:** dictation, app control (accessibility), thumbnails via Quick Look (PDF, video, Office, HEIC; common image
  formats get their preview without it on every platform).
- **Keys:** `safeStorage` uses DPAPI on Windows and the session keyring on Linux (libsecret/kwallet).
  Without a running keyring, connector values and sync keys cannot be stored securely.
- **Plugins from zip archives** need `bsdtar` on Linux (package `libarchive-tools`); .tgz always works.
- Data lives in `%APPDATA%\Alraune` or `~/.config/Alraune` (formerly `leitstand`, copied on first start).
