# Paketierung als macOS-App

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

Daten liegen in `~/Library/Application Support/leitstand/data` (überschreibbar mit `LEITSTAND_DATA_DIR`).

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
