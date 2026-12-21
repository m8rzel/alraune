# Alraune für iPhone

Fernbedienung für Alraune auf deinen Macs (Mac mini, MacBook Pro …). Auf dem iPhone läuft kein Harness: Die App
verbindet sich mit Alraune auf den Macs und zeigt bzw. steuert dort Projekte, Koordinator-Chat, Threads,
Entscheidungen und Geräte.

Eigenständiges Expo-Projekt (SDK 58, expo-router, TypeScript strict), **nicht** Teil eines Workspaces des Desktop-Repos.
Routen liegen in `src/app/`, die Schnittstelle zum Mac in `src/api/contract.ts`.

## Starten

```bash
cd mobile
npm install
npm run start        # = expo start
```

- **Expo Go**: QR-Code mit der Kamera scannen. Alle Module der App (SecureStore, Face ID, SVG, Schriften) sind in
  Expo Go enthalten; Face ID fragt dort mit dem Expo-Go-Text.
- **Dev-Client / eigener Build**: über EAS, nicht lokal in Xcode:
  `eas build --profile development --platform ios`. Vorher einmal `eas init` (es gibt noch keine `eas.json` und
  keine `extra.eas.projectId`). Änderungen an `app.json` (z. B. ATS, Face-ID-Text) greifen erst mit einem neuen Build.
- Bei merkwürdigem Metro-Verhalten: `npx expo start --clear`.
- Nur iOS exportieren: `npx expo export --platform ios`. Web ist bewusst aus – ein Browser schickt einen
  Origin-Header, den der Mac mit 403 ablehnt.

Prüfen: `npx tsc --noEmit`, `npm run lint`, `npx expo-doctor`.

## Voraussetzung: Tailscale

Die App spricht direkt mit dem Peer-Server von Alraune auf dem Mac (`http://<tailscale-ip|magicdns>:47821`).

1. Tailscale auf dem iPhone installieren und mit **demselben Tailscale-Konto** anmelden wie die Macs.
2. Auf dem Mac läuft Alraune (Fernsteuerung an). Der Mac prüft per `tailscale whois`, ob das iPhone zum selben
   Konto gehört.
3. Ein frisch verbundenes iPhone kann bis zu 60 s lang „Mac lehnt ab“ (403) sehen, weil der Mac das whois-Ergebnis
   zwischenspeichert – kurz warten, dann geht es.

## Mac eintragen

Seitenleiste → Einstellungen → **Mac hinzufügen** (oder Geräte → „Mac per Adresse eintragen“):

- Adresse ist die Tailscale-IP (`100.x.y.z`) oder der MagicDNS-Name (`mac-mini.<tailnet>.ts.net`). Ohne Port wird
  `47821` ergänzt.
- Die App ruft `/leitstand/hello` auf und speichert den Mac mit seinem Gerätenamen im Schlüsselbund (SecureStore).
- Danach fragt sie über `devices.list` dieses Macs weitere Geräte ab und schlägt die vor, auf denen Alraune läuft.
  Beim Verbinden trägt sie solche Macs auch selbst ein; einen entfernten Mac trägt sie nicht wieder ein.
- Eigene App mit echten Daten: In `mobile/.env.local` (nicht eingecheckt) `EXPO_PUBLIC_DEFAULT_MACS=100.x.y.z` setzen
  (mehrere kommagetrennt). Ein Build mit dieser Einstellung startet beim ersten Öffnen mit diesen Macs und ohne Demo.
- Die Startseite fasst die Threads aller eingetragenen Macs zusammen und zeigt je Thread den Gerätenamen.
- Entfernen: in den Einstellungen auf den Mac tippen.

Live-Stand: Je Mac läuft eine Long-Poll-Schleife (`/leitstand/remote/events`, `boot` wird mitgeschickt), nur solange
die App im Vordergrund ist. Events lösen Neuladen der betroffenen Daten aus; `message.delta` hängt Text live an.
Meldet der Mac `reset` (Neustart, Puffer übergelaufen) oder war er kurz weg, lädt die App alles neu.

Projekte mit `lockedByDevice` laufen gerade auf einem anderen Mac: Die Eingabe ist dann aus, die App zeigt
„Läuft auf X“ und bietet den Wechsel an, wenn X eingetragen ist.

## Demo-Modus

Solange kein Mac eingetragen ist, zeigt die App Beispieldaten (zwei Demo-Macs „Mac mini“ und „MacBook Pro“ mit
Projekten, laufenden Threads, einer Entscheidung, Live-Ausgabe). Senden, Stoppen, Entscheiden und Starten
funktionieren dort gegen den Demo-Zustand. Mit dem ersten eingetragenen Mac geht der Demo-Modus aus; in den
Einstellungen lässt er sich wieder einschalten.

## Face ID

Vor Stoppen, Starten, Entscheiden und Übertragen fragt die App Face ID (bzw. Code) ab. Abschaltbar in den
Einstellungen. Ohne eingerichtete Biometrie wird nicht blockiert.

## iOS App Transport Security

Der Peer-Server spricht **plain http**; verschlüsselt ist der Weg trotzdem, weil Tailscale ihn über WireGuard führt.
ATS würde http aber blockieren. Deshalb steht in `app.json` unter `ios.infoPlist.NSAppTransportSecurity`:

- `NSExceptionDomains."100.64.0.0/10"` mit `NSExceptionAllowsInsecureHTTPLoads` – der Tailscale-Bereich. Macs werden
  meist per Tailscale-IP (`100.x`) eingetragen, und seit iOS 17 erlaubt ATS IP-Adressen nur noch über solche Einträge
  (IPs und CIDR-Bereiche).
- `NSExceptionDomains.ts.net` mit Subdomains – MagicDNS-Namen.
- `NSAllowsLocalNetworking: true` – Kurznamen ohne Domain (z. B. `mac-mini`) und Tests im lokalen Netz.
- `NSAllowsArbitraryLoads: true` – wirkt ab iOS 10 **nicht**, weil iOS den Schlüssel ignoriert, sobald
  `NSAllowsLocalNetworking` gesetzt ist. Bis 21.12.2026 hing die App daran und erreichte keinen Mac per IP.
- `NSLocalNetworkUsageDescription` – Text, falls iOS nach dem lokalen Netzwerk fragt.

Die App ruft ausschließlich die eingetragenen Macs auf. Entfernt man die Ausnahme, geht keine Verbindung mehr.

## Offen: Rückfall über den Sync-Server

`src/api/select.ts` wählt den Weg: Tailnet zuerst, bei „nicht erreichbar“ Rückfall auf `SyncTransport`
(`src/api/sync.ts`). Der ist noch ein Stub und wirft „Sync-Weg noch nicht verfügbar“ – dann zeigt die App die
Tailnet-Fehlermeldung. Später kommt hier der Ende-zu-Ende-verschlüsselte Weg über den Sync-Server hin, damit die App
auch ohne Tailscale auf dem iPhone funktioniert.

Nicht gebaut: Akku, Thread pausieren, Aufwecken und Terminal (über Tailscale bzw. am iPhone nicht sinnvoll). Geteilt
und Zeitplan sind aus dem Seitenmenü entfernt, bis die Schnittstelle sie liefert. Mitteilungen sind lokal: Sie kommen,
solange die App läuft und Events abholt; echte Push-Nachrichten bei geschlossener App bräuchten APNs und einen Server.
Diktat, Kamera und Dateiwahl brauchen einen nativen Build (nicht Expo Go).

Bedienung nach dem Vorbild der Claude-iOS-App: Tab-Leiste unten (Start, Projekte, Geräte, Bibliothek), schwebende
Kopfknöpfe (links Menü/Zurück, rechts Neu und „…“), Seitenmenü mit den letzten Threads.

## Aufbau

```
src/
  api/        contract.ts (Vertrag), transport.ts, tailnet.ts, sync.ts (Stub), select.ts (Auswahl), demo.ts
  state/      settings, remote (Macs + Long-Poll), data (Laden/Neuladen), live (Deltas), drawer, aggregate
  theme/      Tokens hell/dunkel aus dem Screen-Design, useTheme()
  components/ ui.tsx (Bausteine), Screen (Header), TabBar, Composer, Drawer, Sheet, Messages, BrandMark,
              ArtifactThumb, FormSheet, SettingsPage (Bausteine der Einstellungs-Seiten), ThreadSheets (Modell, Verschieben),
              ThreadList (Threads aller Macs für Seitenleiste und „Alle Threads“)
  app/        (tabs)/ mit _layout, index (Start), projects, devices, library;
              darüber im Stack: project/[id], thread/[id], device/[mac], artifact/[id] (Vollbild-Modal),
              new-thread (Sheet), threads (Alle Threads), settings mit settings/ (connectors, skills, plugins, routing, usage, permissions,
              notifications), add-mac (Sheet)
  lib/        brand (Zeichen K1, Kopie aus src/shared/brand.ts), attachments (Kopie aus src/shared/attachments.ts),
              upload (gestückelt), speech (Diktat), thumbs (Miniaturen-Cache), notifications (lokal), afterSheet,
              format, auth (Face ID), storage, useAction
```

Styling inline aus den Theme-Tokens (kein NativeWind, kein `StyleSheet.create`). Neue Pakete nur mit
`npx expo install <paket>`.
