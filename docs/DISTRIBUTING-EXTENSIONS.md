# Chrome extension for all users

The extension (`extensions/chrome`) talks to the host program
(`extensions/native-host/alraune-bridge-host.cjs`) via Native Messaging. The host program connects to the running app. This document
describes how this works for users who have installed Alraune anywhere, and what is still missing for the Chrome Web Store.

## What Alraune takes care of itself

- **Setup** only happens on click: Settings → Permissions → Browser for tests → Chrome extension → "Set up connection".
  This creates the pairing (`extension-bridge.json`, token), the host program with a launch script
  (`native-host/`) and a copy of the extension (`chrome-extension/`) in the data folder.
- **On every start** everything is refreshed silently, provided it was set up once (`refreshNativeHost`):
  - Pairing, launch script, extension copy and host manifests.
  - All paths come from `process.execPath` and `app.getPath('userData')`. This helps when the app has been moved,
    renamed or updated, and after the data folder migration.
  - Manifests are only written where the browser is installed (its profile folder exists) or where one already exists.
- **Browsers and host manifest locations** (`src/main/browser/native-host-targets.ts`):

| Browser | macOS (`~/Library/Application Support/…`) | Linux (`~/.config/…`) |
|---|---|---|
| Google Chrome | `Google/Chrome/NativeMessagingHosts` | `google-chrome/NativeMessagingHosts` |
| Chrome Beta / Dev / Canary | `Google/Chrome Beta`, `Google/Chrome Dev`, `Google/Chrome Canary` | `google-chrome-beta`, `google-chrome-unstable` |
| Chromium | `Chromium` | `chromium` |
| Microsoft Edge (+ Beta/Dev/Canary) | `Microsoft Edge`, `Microsoft Edge Beta` … | `microsoft-edge`, `microsoft-edge-beta` … |
| Brave | `BraveSoftware/Brave-Browser` | `BraveSoftware/Brave-Browser` |
| Vivaldi | `Vivaldi` | `vivaldi` |
| Arc | `Arc/User Data` | – |
| Alraune's test Chrome | `<data folder>/test-chrome-profile/NativeMessagingHosts` | same |

- **Windows:**
  - The manifest is at `<data folder>\native-host\work.alraune.bridge.json`.
  - Registry keys under HKCU point to it (current user only, no admin rights):
    - `HKCU\Software\Google\Chrome\NativeMessagingHosts\work.alraune.bridge` – applies to Chrome, Brave, Vivaldi and Arc
    - `HKCU\Software\Chromium\NativeMessagingHosts\work.alraune.bridge`
    - `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\work.alraune.bridge`
  - The launch script is a `.bat`. cmd.exe reads it in the OEM code page. That is why the host script and the pairing are
    referenced via `%~dp0` (no umlauts in the file), and `chcp 65001` switches to UTF-8 for the program path.
  - The app listens on a named pipe `\\.\pipe\alraune-<hash of the data folder>` instead of a Unix socket.
  - The registry is never read (`reg query` returns OEM text, and the status is polled every 3 s). Instead,
    `native-host/registry.json` records which keys Alraune pointed at which manifest. The file moves
    with the data folder, and the refresh repoints exactly these keys after the migration.

## Authentication on the socket or pipe

Host and app authenticate each other without transmitting the token:

1. The host sends `{type:'auth', nonce}`.
2. The app replies with its own nonce and `proof = HMAC-SHA256(token, 'app|' + host nonce)`.
3. Only if that matches does the host send `hello` with `proof = HMAC(token, 'host|' + app nonce)`.

A foreign process that creates the pipe first only sees random numbers and HMACs, never the token. A test verifies this with
a simulated foreign server. The app still accepts older hosts that send `hello` with the token. The host
is rewritten on every start, however, so this only happens during the transition period.

## Detecting an old copy of the extension

Alraune puts `alraune-location.json` with the data folder into every copy of the extension. The extension reports it in
`hello`. If the loaded extension comes from a different folder (e.g. `leitstand` before the migration) or is older than
the app's version, Settings → Permissions → Browser for tests → Chrome extension shows: "remove and load from the new folder".

## What is actually tested

**Run (macOS, `tests/native-host-platforms.test.ts`, `tests/extension-bridge.test.ts`):**
- The launch script is in a path with spaces, umlauts and an apostrophe (`Jörg Müller's Daten`). It starts the
  real host program, which authenticates with the token against a real bridge server. A message arrives.

- Authentication by proof: a foreign server gets neither the token nor `hello` nor messages; a wrong proof
  and the plaintext token after `auth` are rejected.

**Only as a unit test with a simulated registry:**
- Host manifest locations per browser and operating system.
- The Windows parts: `.bat` (CRLF, `%~dp0`, `chcp 65001`, `%%`), pipe name, `reg add`, recording of the keys and
  refresh after the migration.

**Not tested:**
- No real Windows machine: registry, `.bat` as host, named pipe with Electron and Chrome's stdio behavior on Windows.
- No real Linux.
- Browsers other than Chrome and Chrome for Testing have not been tried with the extension loaded. The locations come from
  the docs and the Chromium pattern; Arc and Vivaldi are the least certain.

**Remaining risk on Windows:**
- The token can no longer leak via the pipe (see above).
- If another user occupies the pipe first, however, the app cannot listen. The extension then shows "Alraune is closed".
  That is a disruption, not a data leak.
- `chcp 65001` in a `.bat` is considered reliable since Windows 10, but has not been tried here.

## Chrome Web Store: status and what is missing

**Already in place:**
- Manifest V3 with only five permissions: `debugger`, `sidePanel`, `tabGroups`, `tabs`, `nativeMessaging`. No host permissions and no
  content scripts; a test enforces this.
- Icons at 16, 32, 48 and 128 px.
- The host manifest can allow a second extension ID. To do so, set `ALRAUNE_STORE_EXTENSION_ID` in `src/shared/extension-bridge.ts`,
  or for trying it out use the environment variable `ALRAUNE_STORE_EXTENSION_ID`.
  `allowed_origins` then contains the unpacked ID (fixed `key`) and the store ID. On the next start Alraune rewrites the
  manifests.

**Still missing (none of this has been published or submitted):**
1. **Developer account** in the Chrome Web Store (one-time fee, identity verification) with a fixed publisher address.
2. **Remove `key` from the manifest:** the store rejects a manifest with `key` or assigns its own ID.
   - The upload package therefore needs a build step that removes `key`.
   - Then enter the assigned ID in `ALRAUNE_STORE_EXTENSION_ID` and ship an app version with that ID
     before the store version goes live.
3. **Privacy policy** (public URL, e.g. alraune.work/datenschutz-erweiterung). It must state:
   - The extension reads tab titles and addresses only to group agent tabs.
   - It sends nothing to the network, only via Native Messaging to the local app.
   - Screenshots come from the app and are not stored.
4. **Justification per permission** in the store form (single purpose: "Watch and intervene when Alraune agents work in the browser"):
   - `debugger`: controls the tabs the extension opened for Alraune in "My Chrome", never other tabs (`control.js`).
   - `nativeMessaging`: connection to the locally installed Alraune app, the only data source.
   - `tabs`: recognizes the tabs Alraune opened for an agent (start address `about:blank#alraune-…`) to group them.
   - `tabGroups`: creates and names the "Alraune" tab group.
   - `sidePanel`: side panel with history, stop button and messages to the thread.
5. **Data usage disclosures** (section "Privacy practices"): no data collection, no sale, no transfer to third parties.
6. **Store graphics:**
   - at least one screenshot at 1280×800 or 640×400 (side panel with an agent at work, popup)
   - small tile 440×280
   - optional marquee 1400×560
   - an icon at 128 px with a 96 px motif plus padding
   - The popup screenshots in `dist/neuNN/screenshots-popup/` are a start, but are not store-sized.
7. **Description** (short, at most 132 characters, and long) in English and German. Plus a note that the
   Alraune app is required, with a link to the download.
8. **Review risk:**
   - `debugger`, `nativeMessaging` and `tabs` lead to closer review. Reviewers therefore need instructions on how to see the
     extension without the app: the popup then shows "Not set up" with help.
   - They may also want a test version of the app.
