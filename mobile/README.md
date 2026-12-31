# Alraune for iPhone and Android

Remote control for Alraune on your Macs (Mac mini, MacBook Pro …). No harness runs on the phone: the app connects
to Alraune on the Macs and shows and controls projects, coordinator chat, threads, decisions and devices there.

Standalone Expo project (SDK 58, expo-router, TypeScript strict), **not** part of a workspace of the desktop repo.
Routes live in `src/app/`, the interface to the Mac in `src/api/contract.ts`.

## Getting started

```bash
cd mobile
npm install
npm run start        # = expo start
```

- **Expo Go**: scan the QR code with the camera. It includes the modules the app uses (SecureStore, Face ID, SVG, fonts)
  except our own `modules/web-zoom`, so artifacts need a build of the app; Face ID asks with the Expo Go text.
- **Dev client / own build**: via EAS, not locally in Xcode:
  `eas build --profile development --platform ios`. Run `eas init` once first (there is no `eas.json` and no
  `extra.eas.projectId` yet). Changes to `app.json` (e.g. ATS, Face ID text) only take effect with a new build.
- **TestFlight**: `APPLE_TEAM_ID=… ./scripts/testflight.sh` on a Mac with Xcode builds the app for the App Store and
  uploads it to App Store Connect (`--no-upload` only builds). It needs the paid Apple Developer Program, an app entry
  for `io.spacelane.alraune.ios` in App Store Connect and an account signed in in Xcode or an API key. Your own Macs
  from `.env.local` are left out on purpose: testers start in demo mode.
- If Metro behaves oddly: `npx expo start --clear`.
- Export iOS only: `npx expo export --platform ios`. Web is deliberately off – a browser sends an Origin header,
  which the Mac rejects with 403.

Checks: `npx tsc --noEmit`, `npm run lint`, `npx expo-doctor`.

## App Store entry

Texts, pictures and scripts of the store entry are in `store/`. For an update:

1. `node store/backup.mjs` saves the current entry to `dist/store-backup/`.
2. Edit `store/texts/de-DE.json` and `en-US.json`, above all `whatsNew` (Apple's limits: name and subtitle 30 characters, promotional text 170,
   keywords 100), `slides.json` (words on the pictures) and `review-notes.txt` (how Apple tests without a Mac).
3. If screens changed: take new pictures of the demo mode at 1206 × 2622 (iPhone 18 Pro) into `store/shots/<language>/`,
   sample data only, then `node store/render.mjs` (needs Playwright, see its head).
4. Create the new version in App Store Connect, upload a build with `scripts/testflight.sh`, then
   `node store/upload.mjs all <build number>`.
5. `node store/submit.mjs` compares the entry with `store/texts/`; with `--submit` it also hands the version in for review.
   The scripts leave price, countries, review contact, app privacy, content rights and compliance answers alone. Mainland
   China is switched off on purpose: Apple's questions about AI services there are answered "No" for that reason.

`backup.mjs`, `upload.mjs` and `submit.mjs` need `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID`. If the app starts to store or send other
data, the privacy page of the website and the app privacy answers in App Store Connect have to change with it.

## Android

The same app runs on Android (package `io.spacelane.alraune.android`). What differs:

- `src/i18n/device.android.ts` has the wording for texts that name the iPhone, Face ID or iOS. A new text that names the
  iPhone needs a line there in both languages.
- Plain http is allowed for the whole app (`expo-build-properties`, `usesCleartextTraffic`): Android cannot allow it for an
  IP range, only for host names. The route is still encrypted by Tailscale.
- Pictures with zoom and videos in the chat run in a WebView page (`ChatMedia.tsx`).

**Installable file (APK)** for handing out directly, without a store:

1. Android SDK (`ANDROID_HOME`) and JDK 17 (`JAVA_HOME`).
2. The release key in `~/.alraune-android/` with `signing.properties` (`storeFile`, `storePassword`, `keyAlias`,
   `keyPassword`); read by `plugins/with-release-signing.js`. Never check it in, and keep a backup: phones only accept an
   update signed with the same key.
3. Raise `expo.version` and `expo.android.versionCode` in `app.json`; every update needs a higher `versionCode`.
4. `npm ci && npm run build:apk` → `dist/Alraune-<version>-<versionCode>.apk` (64-bit and 32-bit ARM). Addresses from
   `.env.local` are left out.

## Languages

The app starts in the language of the phone, German or otherwise English; another one can be chosen (Settings → **Language**; stored with the other
settings in SecureStore). Changing the language rebuilds the screen tree and returns to Settings.

- `src/i18n/index.ts`: `t()`, `tn()`, `setLocale()`, `getLocale()`, `localeTag()` – a copy of
  `src/shared/i18n/index.ts` from the desktop app with the same API (Metro does not resolve paths outside `mobile/`).
- `src/i18n/de.ts`: German catalog. The text inside `t()` is the English source; the catalog maps it to German.
  Placeholders use `{name}`: `t('Remove {name}?', { name })`. Counted text uses
  `tn(n, '{count} thread', '{count} threads')`.
- Never call `t()` at module level (constants, top-level arrays): keep the English text in the constant and call
  `t()` where it is shown.
- Dates and numbers use `localeTag()` instead of a fixed `'de-DE'`; dictation listens in the app language.
- Permission texts in `app.json` are English; German versions for German iOS devices are in `locales/de.json`.
- The demo data (`src/api/demo.ts`) follows the app language as well.
- Text that travels to the Mac stays as it is on the wire (e.g. the attachments block in
  `src/lib/attachments.ts`), so the desktop can still parse it.

## Requirement: Tailscale

The app talks directly to the Alraune peer server on the Mac (`http://<tailscale-ip|magicdns>:47821`).

1. Install Tailscale on the iPhone and sign in with **the same Tailscale account** as the Macs.
2. Alraune runs on the Mac (remote control on). The Mac checks via `tailscale whois` whether the iPhone belongs to
   the same account.
3. A newly connected iPhone may see “The Mac refuses” (403) for up to 60 s, because the Mac caches the whois
   result – wait a moment, then it works.

## Adding a Mac

Sidebar → Settings → **Add Mac** (or Devices → “Add Mac by address”):

- The address is the Tailscale IP (`100.x.y.z`) or the MagicDNS name (`mac-mini.<tailnet>.ts.net`). Without a port,
  `47821` is added.
- The app calls `/leitstand/hello` and saves the Mac with its device name in the Keychain (SecureStore).
- It then asks this Mac for more devices via `devices.list` and suggests the ones running Alraune. When connecting,
  it also adds such Macs on its own; a Mac you removed is not added again.
- Own app with real data: set `EXPO_PUBLIC_DEFAULT_MACS=100.x.y.z` in `mobile/.env.local` (not checked in; several
  separated by commas). A build with this setting starts with these Macs and without demo mode on first launch.
- The home screen combines the threads of all added Macs and shows the device name for each thread.
- Removing: tap the Mac in Settings.

Live state: one long-poll loop runs per Mac (`/leitstand/remote/events`, `boot` is sent along), only while the app is
in the foreground. Events trigger a reload of the affected data; `message.delta` appends text live. If the Mac reports
`reset` (restart, buffer overflow) or was briefly gone, the app reloads everything.

Projects with `lockedByDevice` are currently running on another Mac: input is then off, the app shows
“Running on X” and offers to switch if X has been added.

## New project

Projects → “New project” browses the folders of a Mac, creates a new folder there if needed and turns the chosen folder
into a project (`src/app/new-project.tsx`). The Mac only shows folders below the home folder, external drives and places
that already contain projects. It needs an Alraune on the Mac that knows `projects.folders`; an older one gets a hint.

## Harness and model

The button next to "+" in the input field shows harness, model and effort and opens the choice (`components/EngineSheet.tsx`), as on the desktop:

- Home: coordinator or, without a project, automatic; a fixed harness starts a thread with it.
- Project: the coordinator's. Its account is only shown, it is set in the project settings on the Mac.
- Thread: model, effort and account at once, another harness with the next message ("Just this once" or as a rule). This needs
  `harnessSwitch` in `remote.status`; with an older Mac the other harnesses are locked with a hint, because it would silently ignore the switch.
- Runa: one choice for all projects of a Mac, also under "Heartbeat". Model and effort need a Mac whose `runa.overview` sends `model`.

Signing in and installing stay on the Mac.

## Simulator

The phone button in a thread shows the simulator (iPhone or Android) that runs on the Mac: live picture, tapping, swiping, text, Home,
rotate and photo, for Android also Back and recent apps. It appears when the thread uses a
simulator or one can be chosen; if Xcode or Baguette is missing on the Mac, the "…" menu leads to the explanation. With an
older Alraune on the Mac both stay hidden.

- `src/app/simulator/[id].tsx` is the screen, `src/state/simulator.ts` the state, `src/components/SimulatorDevice.tsx` the
  picture and touches, `src/lib/simInput.ts` the order of the input.
- The picture is a stream of JPEGs in a WebView and only runs while the screen is open and the app is in the foreground.
- Devices that were started outside Alraune have to be opened in the thread on the Mac first.

## Demo mode

As long as no Mac has been added, the app shows sample data (two demo Macs, “Mac mini” and “MacBook Pro”, with
projects, running threads, a decision and live output). Sending, stopping, deciding and starting work against the
demo state there. Demo mode turns off with the first added Mac; it can be turned back on in Settings.

## Face ID

Before stopping, starting, deciding and transferring, the app asks for Face ID (or the passcode). It can be turned off
in Settings. Without biometrics set up, nothing is blocked.

## iOS App Transport Security

The peer server speaks **plain http**; the route is still encrypted because Tailscale carries it over WireGuard.
ATS would block http, though. That is why `app.json` has under `ios.infoPlist.NSAppTransportSecurity`:

- `NSExceptionDomains."100.64.0.0/10"` with `NSExceptionAllowsInsecureHTTPLoads` – the Tailscale range. Macs are
  usually added by Tailscale IP (`100.x`), and since iOS 17 ATS only allows IP addresses through such entries
  (IPs and CIDR ranges).
- `NSExceptionDomains.ts.net` with subdomains – MagicDNS names.
- `NSAllowsLocalNetworking: true` – short names without a domain (e.g. `mac-mini`) and tests on the local network.
- `NSAllowsArbitraryLoads: true` – has **no** effect since iOS 10, because iOS ignores the key as soon as
  `NSAllowsLocalNetworking` is set. Until 21 Dec 2026 the app relied on it and could not reach any Mac by IP.
- `NSLocalNetworkUsageDescription` – text in case iOS asks about the local network.

The app only calls the Macs you added. Remove the exception and no connection works anymore.

## Open: fallback via the sync server

`src/api/select.ts` picks the route: tailnet first, on “unreachable” fall back to `SyncTransport`
(`src/api/sync.ts`). That is still a stub and throws “Sync route not available yet” – the app then shows the tailnet
error message. Later, the end-to-end encrypted route via the sync server goes here, so the app also works without
Tailscale on the iPhone.

Not built: battery, pausing a thread, wake-up and terminal (not useful over Tailscale or on the iPhone). Shared and
schedule are removed from the side menu until the interface provides them. Notifications are local: they arrive while
the app is running and fetching events; real push notifications with the app closed would need APNs and a server.
Dictation, camera and file picking need a native build (not Expo Go).

Interaction modeled on the Claude iOS app: tab bar at the bottom (Home, Chats, Projects, Devices, Library), floating header
buttons (menu/back on the left, New and “…” on the right), side menu with the latest threads.

## Artifacts

An artifact fills the whole screen; only the close button and the pill (request changes, comments, share, “…”) float above
it. The area behind them and the status bar take the page's own background color. Markdown documents get the app's reading
layout (large title, chips, sections that fold up, scrolling tables) by script in the WebView, so documents saved by any
version of Alraune look the same: `src/lib/artifactPage.ts`. Under “…” → Versions, a tap shows an older version; when a
newer one arrives while the artifact is open, a bar offers it instead of replacing the page.

Zoom: two fingers, or a double tap at a point and back. The web view zooms itself, so pages are drawn again in full sharpness.
The page recognizes the double tap (`src/lib/webZoom.ts`, not on links, buttons, canvases or anything that reacts to the tap), the
local native module `modules/web-zoom` zooms; it needs a build of the app, Expo Go does not have it. A tap on a board of a
design opens all boards as one page to swipe through (`src/lib/boardDeck.ts`). The WebView on Android shows no PDFs: there
the module draws the pages as pictures (`components/PdfPages.tsx`).

Share (`components/ShareArtifactSheet.tsx`) offers a read link (7 days) and the file formats of the desktop's download menu. The
Mac builds the file or link, then the phone's share sheet opens, on the iPhone with “Save to Files”. A Mac without
`remote.artifact.options` gets the hint to update.

## Structure

```
src/
  api/        contract.ts (contract), transport.ts, tailnet.ts, sync.ts (stub), select.ts (route choice), demo.ts
  state/      settings, remote (Macs + long poll), data (loading/reloading), live (deltas), drawer, aggregate
  theme/      light/dark tokens from the screen design, useTheme()
  i18n/       index.ts (t, tn, setLocale, localeTag – copy of the desktop module), de.ts (German catalog)
  components/ ui.tsx (building blocks), Screen (header), TabBar, Composer, Drawer, Sheet, Messages, BrandMark,
              ArtifactThumb, FormSheet, SheetPage (frame of modal screens), SettingsPage (building blocks of the settings pages), ThreadSheets (harness and model of a thread and of the coordinator, move), EngineSheet (the choice itself),
              ThreadList (threads of all Macs for the sidebar, “Chats” and “All threads”), SidebarRows (projects, artifacts, interrupted threads),
              ProjectIcon (symbol, own image or initials as on the desktop)
  app/        (tabs)/ with _layout, index (home), chats (without a project), projects, devices, library;
              on top in the stack: project/[id], thread/[id], device/[mac], artifact/[id] (full-screen modal),
              new-thread (sheet), new-project (sheet), threads (all threads), settings with settings/ (connectors, skills, plugins, routing,
              usage, permissions, notifications), add-mac (sheet)
  lib/        artifactPage (page color, document layout), displayFont (headline font for documents), brand (mark K1, copy of src/shared/brand.ts), attachments (copy of src/shared/attachments.ts),
              tool-labels (copy of src/shared/tool-labels.ts), upload (chunked), speech (dictation), thumbs (thumbnail
              cache), notifications (local), afterSheet, format, auth (Face ID), storage, useAction
```

Styling inline from the theme tokens (no NativeWind, no `StyleSheet.create`). Add new packages only with
`npx expo install <package>`.

## Projects as on the desktop

- `state/sidebar.tsx` loads the projects of all Macs and per Mac `sidebar.view` (order, symbols, sorting, pinned and opened artifacts, image
  versions) once for the whole app; own images only when their version changed (`sidebar.images`), kept in `sidebar.json`.
- `lib/sidebarOrder.ts` is an exact copy of the desktop's `src/shared/sidebar-order.ts`: `cp src/shared/sidebar-order.ts mobile/src/lib/sidebarOrder.ts`.
- Several Macs (`lib/sidebar.ts`): Macs count in the order in which they were added; those that do not tell their order come after the others.
  Pinned: first those of the first Mac in its own order, then the next Mac's. Recent items and tasks: all Macs together, last activity first.
  A project on several Macs appears once, at the place its first Mac gives it, and opens on the Mac where it runs.
- Every other list of projects (projects page, targets on the home page, new thread, new task for Runa, moving a thread) uses `orderedProjects` or
  `inProjectOrder`: pinned as above, then the rest Mac by Mac, by name. Activity never moves anything there.
- A Mac may name projects of another computer that are pinned there (`peerPins` in `sidebar.view`); they stand among the pinned ones. Macs that
  do not send it only pin their own.
- Macs without `sidebar.view` (403): own images via `projects.icons`, otherwise initials; pinned projects by name.

## Runa

- Page "Runa" (`runa.tsx`), opened from the sidebar, not from the tab bar: one Mac at a time, what she says, what needs you, one leaf per project, input field to her. `runa-project.tsx` is her page in a
  project (button in the chat header), `runa-task.tsx` gives or changes a task, `runa-heartbeat.tsx` shows her looks and settings.
- `lib/runa.ts` holds labels, speech and moods as on the desktop; `components/runa/RunaMessage.tsx` shows her messages in the project chat.
- The figure is the desktop's: `node mobile/scripts/build-runa-figure.mjs` (repo root) packs `figure.js` with three.js into `components/runa/figurePage.ts`
  for a WebView. `tests/mobile-runa.test.ts` fails if it is outdated. Until it is drawn, and whenever 3D is not available, a picture stands there.
- Macs that do not know her channels answer 403: the page says so, the button in the project is missing.
- Long press on a thread opens its menu with "Delete"; the Mac says beforehand what would be lost.
