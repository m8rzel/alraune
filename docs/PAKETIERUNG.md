# Paketierung als macOS-, Windows- und Linux-App

## Lokal bauen

```bash
npm run dist:dir   # dist/mac-arm64/Alraune.app, schnell, zum Ausprobieren
npm run dist:mac   # zusätzlich dist/Alraune-<version>-arm64.dmg
```

Die App ist **nicht signiert** (nur Ad-hoc-Signatur von electron-builder) und nicht notarisiert.
Auf diesem Mac startet sie per Rechtsklick → Öffnen. Auf einem anderen Mac blockiert Gatekeeper sie,
bis sie signiert und notarisiert ist.

Aus dem Finder gestartet übernimmt die App den PATH der Login-Shell (`src/main/index.ts`, `adoptLoginShellPath`),
damit `claude`, `codex`, `gemini` und `opencode` gefunden werden.

Daten liegen in `~/Library/Application Support/Alraune/data` (überschreibbar mit `LEITSTAND_DATA_DIR`). Bis 0.1.x hieß der Ordner `leitstand`; beim ersten Start der neuen Version wird er kopiert und geprüft, der alte bleibt als Sicherung liegen (`src/main/user-data-migration.ts`).

## Was für Signierung, Notarisierung und Auto-Update fehlt

Vorbereitet in `electron-builder.yml` und `build/entitlements.mac.plist`, aber aus. Dafür brauche ich von dir:

1. **Apple Developer Program** (99 €/Jahr) mit deinem Apple-Konto.
2. Ein Zertifikat **„Developer ID Application“** im Schlüsselbund dieses Macs (Xcode → Settings → Accounts → Manage Certificates).
   Danach in `electron-builder.yml` `identity: null` entfernen.
3. Für die Notarisierung ein **App-spezifisches Passwort** (appleid.apple.com) oder einen **App Store Connect API-Key**
   und deine **Team-ID**. Die gehören in Umgebungsvariablen (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`)
   bzw. in die Secrets der CI, nie ins Repo. Danach `notarize: true`.
4. **Auto-Update** (gebaut): Die CI lädt bei signierten Builds `updates/latest-mac.yml`, die ZIP und ihre Blockmap in den
   Hetzner-Bucket (`publish` in `electron-builder.yml`, Upload in `release-mac.yml`, latest-mac.yml zuletzt). Die App
   (`src/main/updater.ts`, electron-updater) prüft 5 s nach dem Start und alle 30 Minuten und lädt im Hintergrund. Ist
   ein Update in den ersten 3 Minuten nach dem Start geladen und läuft kein Thread, startet sie sofort neu; sonst
   zeigen Sidebar (unten links) und Einstellungen → Allgemein „Neu starten“, spätestens beim Beenden wird eingespielt.
   Nur signierte Apps können sich aktualisieren: Versionen vor dem Updater (bis 0.1.5) einmal von Hand aus der DMG
   installieren. Alte ZIPs unter `updates/` räumt noch niemand auf.

## Diktat (nativer Helfer)

Das Mikrofon im Composer nutzt einen kleinen Swift-Helfer (`native/dictation/main.swift`) mit der macOS-Spracherkennung
(`SFSpeechRecognizer`, auf dem Gerät, wenn verfügbar; ohne Schlüssel). `npm run build:native` baut ihn nach
`build/native/leitstand-dictation`; `dist:dir`/`dist:mac` tun das selbst und legen ihn nach `Contents/Resources/bin/`.

- Der Helfer läuft als Kindprozess von Alraune. macOS ordnet die Mikrofon- und Spracherkennungs-Erlaubnis deshalb der
  App zu; deren Info.plist braucht `NSMicrophoneUsageDescription` und `NSSpeechRecognitionUsageDescription`
  (`mac.extendInfo`). Fehlen sie, bricht macOS den Helfer mit SIGABRT ab – so auch beim Start aus einem Terminal oder
  aus `npm run dev` (Electron.app hat keine Spracherkennungs-Begründung). Diktat also in der gepackten App testen.
- `com.apple.security.device.audio-input` steht in `build/entitlements.mac.plist`. Solange `identity: null` gilt,
  signiert electron-builder nicht (nur Linker-Ad-hoc-Signatur, ohne Hardened Runtime), die Berechtigung wirkt dann gar
  nicht und wird auch nicht gebraucht. Mit Developer-ID und Hardened Runtime ist sie Pflicht, sonst bleibt das Mikrofon stumm.
- Verweigerte Erlaubnis: Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon bzw. Spracherkennung → Alraune.
- `leitstand-dictation --probe` zeigt den Stand der Erlaubnisse, ohne Dialog und ohne Aufnahme.

## Windows und Linux

Seit Dezember 2026 baut derselbe Workflow (`.github/workflows/release-mac.yml`, Name „App-Build“) bei jedem Push auf
main neben der Mac-App auch Windows (x64) und Linux (x64), mit derselben Versionsnummer. Die beiden Jobs laufen auf dem
eigenen Linux-Runner (netcup) im Bau-Image `electronuserland/builder:wine`; GitHub-Runner werden nicht gebraucht.

| Datei im Bucket | Was |
| --- | --- |
| `latest/Alraune-x64-setup.exe` | Windows-Installer (NSIS, je Nutzer, ohne Admin-Rechte) |
| `latest/Alraune-x86_64.AppImage` | Linux, läuft auf fast jeder Distribution, aktualisiert sich selbst |
| `latest/Alraune-amd64.deb` | Debian/Ubuntu (`sudo apt install ./Alraune-amd64.deb`), Update über die neue .deb |
| `updates/latest.yml`, `updates/latest-linux.yml` | Auto-Update für Windows bzw. AppImage |

`releases.json` führt je Version zusätzlich `downloads` mit allen Plattformen (`macos-arm64`, `windows-x64`,
`linux-x64-appimage`, `linux-x64-deb`); `latest.downloads[].stableUrl` ist der feste Link. Die bisherigen Felder (`url`,
`size`, `sha256`, `signed`) bleiben die der Mac-DMG. Geschrieben wird die Liste im Job `manifest`, sobald die Mac-App oben
liegt; scheitert Windows oder Linux, erscheint die Version trotzdem, nur ohne diese Downloads.

**Native Module ohne Windows-Rechner:** better-sqlite3 bringt fertige N-API-Binärdateien für alle Plattformen mit, node-pty
für Windows und macOS. Nur node-pty für Linux wird im Job gebaut (gegen die Node-Header, N-API läuft so auch in Electron).
`electron-builder.yml` packt je Plattform nur die passende Binärdatei ein.

Lokal bauen:

```bash
npm run dist:linux   # dist/Alraune-<version>-x86_64.AppImage und -amd64.deb (auf Linux)
npm run dist:win     # dist/Alraune-<version>-x64-setup.exe (auf Windows, oder auf Linux mit Wine)
```

Was unter Windows und Linux anders ist:

- **Unsigniert.** Windows SmartScreen warnt beim ersten Start („Weitere Informationen“ → „Trotzdem ausführen“). Das
  Auto-Update für Windows prüft ohne `publisherName` keine Signatur und läuft trotzdem.
- **Fenster:** Rahmen und Knöpfe des Systems, die Menüleiste erscheint mit Alt. Kürzel mit Strg statt ⌘
  (`src/renderer/src/lib/shortcuts.ts`); die Windows-Taste bleibt dem System.
- **CLIs:** gesucht wird auch unter `%APPDATA%\npm` und `%USERPROFILE%\.local\bin`, mit den Endungen .exe, .cmd, .bat.
  npm-Shims (`codex.cmd`, `gemini.cmd`) startet Alraune direkt mit node statt über cmd.exe (`launchable` in
  `src/main/harness/util.ts`). Unter Linux übernimmt die App wie auf dem Mac den PATH der Login-Shell.
- **Terminal im Thread:** Windows PowerShell, Linux die Login-Shell (`$SHELL`, sonst bash).
- **Nur auf dem Mac:** Diktat, App-Steuerung (Bedienungshilfen), Vorschaubilder über Quick Look.
- **Schlüssel:** `safeStorage` nutzt unter Windows DPAPI, unter Linux den Schlüsselbund der Sitzung (libsecret/kwallet).
  Ohne laufenden Schlüsselbund lassen sich Connector-Werte und Sync-Schlüssel nicht sicher speichern.
- **Plugins aus Zip-Archiven** brauchen unter Linux `bsdtar` (Paket `libarchive-tools`); .tgz geht immer.
- Daten liegen unter `%APPDATA%\Alraune` bzw. `~/.config/Alraune` (früher `leitstand`, wird beim ersten Start kopiert).
