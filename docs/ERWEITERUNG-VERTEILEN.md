# Chrome-Erweiterung für alle Nutzer

Die Erweiterung (`extensions/chrome`) spricht über Native Messaging mit dem Host-Programm
(`extensions/native-host/alraune-bridge-host.cjs`). Das Host-Programm verbindet sich mit der laufenden App. Dieses Dokument
beschreibt, wie das bei Nutzern funktioniert, die Alraune irgendwo installiert haben, und was für den Chrome Web Store noch fehlt.

## Was Alraune selbst erledigt

- **Einrichten** passiert nur auf Klick: Einstellungen → Browser für Tests → Chrome-Erweiterung → „Verbindung einrichten“.
  Dabei entstehen im Datenordner die Kopplung (`extension-bridge.json`, Token), das Host-Programm mit Start-Skript
  (`native-host/`) und eine Kopie der Erweiterung (`chrome-extension/`).
- **Bei jedem Start** wird alles still aufgefrischt, sofern einmal eingerichtet wurde (`refreshNativeHost`):
  - Kopplung, Start-Skript, Erweiterungs-Kopie und Host-Manifeste.
  - Alle Pfade kommen aus `process.execPath` und `app.getPath('userData')`. Das hilft, wenn die App verschoben,
    umbenannt oder aktualisiert wurde und nach dem Umzug des Datenordners.
  - Manifeste werden nur dort geschrieben, wo der Browser installiert ist (sein Profilordner existiert) oder schon eines liegt.
- **Browser und Orte des Host-Manifests** (`src/main/browser/native-host-targets.ts`):

| Browser | macOS (`~/Library/Application Support/…`) | Linux (`~/.config/…`) |
|---|---|---|
| Google Chrome | `Google/Chrome/NativeMessagingHosts` | `google-chrome/NativeMessagingHosts` |
| Chrome Beta / Dev / Canary | `Google/Chrome Beta`, `Google/Chrome Dev`, `Google/Chrome Canary` | `google-chrome-beta`, `google-chrome-unstable` |
| Chromium | `Chromium` | `chromium` |
| Microsoft Edge (+ Beta/Dev/Canary) | `Microsoft Edge`, `Microsoft Edge Beta` … | `microsoft-edge`, `microsoft-edge-beta` … |
| Brave | `BraveSoftware/Brave-Browser` | `BraveSoftware/Brave-Browser` |
| Vivaldi | `Vivaldi` | `vivaldi` |
| Arc | `Arc/User Data` | – |
| Alraunes Test-Chrome | `<Datenordner>/test-chrome-profile/NativeMessagingHosts` | ebenso |

- **Windows:**
  - Das Manifest liegt unter `<Datenordner>\native-host\work.alraune.bridge.json`.
  - Darauf zeigen Registry-Schlüssel unter HKCU (nur dieser Nutzer, keine Adminrechte):
    - `HKCU\Software\Google\Chrome\NativeMessagingHosts\work.alraune.bridge` – gilt für Chrome, Brave, Vivaldi und Arc
    - `HKCU\Software\Chromium\NativeMessagingHosts\work.alraune.bridge`
    - `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\work.alraune.bridge`
  - Das Start-Skript ist eine `.bat`. cmd.exe liest sie in der OEM-Codepage. Deshalb werden Host-Skript und Kopplung
    über `%~dp0` angesprochen (ohne Umlaute in der Datei), und `chcp 65001` schaltet für den Programmpfad auf UTF-8.
  - Die App lauscht auf einer benannten Pipe `\\.\pipe\alraune-<hash des Datenordners>` statt auf einem Unix-Socket.
  - Die Registry wird nie gelesen (`reg query` liefert OEM-Text, und der Status wird alle 3 s abgefragt). Stattdessen
    merkt sich `native-host/registry.json`, welche Schlüssel Alraune auf welches Manifest gesetzt hat. Die Datei zieht
    mit dem Datenordner um, und das Auffrischen biegt nach dem Umzug genau diese Schlüssel um.

## Anmeldung am Socket bzw. an der Pipe

Host und App weisen sich gegenseitig aus, ohne das Token zu übertragen:

1. Der Host schickt `{type:'auth', nonce}`.
2. Die App antwortet mit eigener Nonce und `proof = HMAC-SHA256(token, 'app|' + Nonce des Hosts)`.
3. Erst wenn das stimmt, schickt der Host `hello` mit `proof = HMAC(token, 'host|' + Nonce der App)`.

Ein fremder Prozess, der die Pipe vorher anlegt, sieht nur Zufallszahlen und HMACs, nie das Token. Ein Test prüft das mit
einem nachgebauten fremden Server. Ältere Hosts, die `hello` mit Token schicken, nimmt die App weiter an. Der Host wird
aber bei jedem Start neu geschrieben, deshalb kommt das nur in der Übergangszeit vor.

## Alte Kopie der Erweiterung erkennen

Alraune legt in jede Kopie der Erweiterung `alraune-location.json` mit dem Datenordner. Die Erweiterung meldet ihn im
`hello`. Stammt die geladene Erweiterung aus einem anderen Ordner (z. B. `leitstand` vor dem Umzug) oder ist sie älter als
die Version der App, zeigt Einstellungen → Chrome-Erweiterung: „entfernen und aus dem neuen Ordner laden“.

## Was wirklich getestet ist

**Gelaufen (macOS, `tests/native-host-platforms.test.ts`, `tests/extension-bridge.test.ts`):**
- Das Start-Skript liegt in einem Pfad mit Leerzeichen, Umlauten und Hochkomma (`Jörg Müller's Daten`). Es startet das
  echte Host-Programm, das sich mit dem Token an einem echten Bridge-Server anmeldet. Eine Nachricht kommt an.

- Anmeldung per Nachweis: ein fremder Server bekommt weder Token noch `hello` noch Nachrichten; ein falscher Nachweis
  und das Token im Klartext nach `auth` werden abgelehnt.

**Nur als Unit-Test mit nachgebauter Registry:**
- Orte der Host-Manifeste je Browser und Betriebssystem.
- Die Windows-Teile: `.bat` (CRLF, `%~dp0`, `chcp 65001`, `%%`), Pipe-Name, `reg add`, Aufzeichnung der Schlüssel und
  Auffrischen nach dem Umzug.

**Nicht getestet:**
- Kein echter Windows-Rechner: Registry, `.bat` als Host, benannte Pipe mit Electron und Chromes stdio-Verhalten unter Windows.
- Kein echtes Linux.
- Die Browser außer Chrome und Chrome for Testing sind nicht mit geladener Erweiterung ausprobiert. Die Orte stammen aus
  den Dokus und dem Chromium-Muster; bei Arc und Vivaldi ist das am unsichersten.

**Rest-Risiko unter Windows:**
- Das Token kann über die Pipe nicht mehr abfließen (siehe oben).
- Belegt ein anderer Nutzer die Pipe vorher, kann die App aber nicht lauschen. Dann zeigt die Erweiterung „Alraune ist zu“.
  Das ist eine Störung, kein Datenabfluss.
- `chcp 65001` in einer `.bat` gilt seit Windows 10 als zuverlässig, ist hier aber nicht ausprobiert.

## Chrome Web Store: Stand und was fehlt

**Schon da:**
- Manifest V3 mit nur vier Rechten: `sidePanel`, `tabGroups`, `tabs`, `nativeMessaging`. Keine Host-Rechte und keine
  Inhaltsskripte; ein Test erzwingt das.
- Symbole in 16, 32, 48 und 128 px.
- Das Host-Manifest kann eine zweite Erweiterungs-ID zulassen. Dafür in `src/shared/extension-bridge.ts`
  `ALRAUNE_STORE_EXTENSION_ID` setzen oder zum Ausprobieren die Umgebungsvariable `ALRAUNE_STORE_EXTENSION_ID` nutzen.
  `allowed_origins` enthält dann die entpackte ID (fester `key`) und die Store-ID. Beim nächsten Start schreibt Alraune die
  Manifeste neu.

**Fehlt noch (nichts davon ist veröffentlicht oder eingereicht):**
1. **Entwicklerkonto** im Chrome Web Store (einmalige Gebühr, Identitätsprüfung) mit einer festen Herausgeber-Adresse.
2. **`key` aus dem Manifest nehmen:** Der Store lehnt ein Manifest mit `key` ab bzw. vergibt eine eigene ID.
   - Das Hochlade-Paket braucht deshalb einen Bauschritt, der `key` entfernt.
   - Danach die vergebene ID in `ALRAUNE_STORE_EXTENSION_ID` eintragen und eine App-Version mit dieser ID ausliefern,
     bevor die Store-Version live geht.
3. **Datenschutzerklärung** (öffentliche URL, z. B. alraune.work/datenschutz-erweiterung). Sie muss sagen:
   - Die Erweiterung liest Tab-Titel und -Adressen nur, um Agenten-Tabs zu gruppieren.
   - Sie sendet nichts ins Netz, sondern nur über Native Messaging an die lokale App.
   - Bildschirmfotos kommen von der App und werden nicht gespeichert.
4. **Begründung je Recht** im Store-Formular (Single Purpose: „Zuschauen und eingreifen, wenn Alraune-Agenten im Browser arbeiten“):
   - `nativeMessaging`: Verbindung zur lokal installierten Alraune-App, einzige Datenquelle.
   - `tabs`: erkennt die Tabs, die Alraune für einen Agenten geöffnet hat (Startadresse `about:blank#alraune-…`), um sie zu gruppieren.
   - `tabGroups`: legt die Tab-Gruppe „Alraune“ an und benennt sie.
   - `sidePanel`: Seitenleiste mit Verlauf, Stopp-Knopf und Nachricht an den Thread.
5. **Datennutzungs-Angaben** (Abschnitt „Privacy practices“): keine Datenerhebung, kein Verkauf, keine Übertragung an Dritte.
6. **Store-Grafiken:**
   - mindestens ein Screenshot mit 1280×800 oder 640×400 (Seitenleiste mit Agent bei der Arbeit, Popup)
   - kleine Kachel 440×280
   - optional Marquee 1400×560
   - ein Symbol mit 128 px und 96 px Motiv plus Rand
   - Die Popup-Screenshots in `dist/neuNN/screenshots-popup/` sind ein Anfang, haben aber nicht die Store-Größe.
7. **Beschreibung** (kurz, höchstens 132 Zeichen, und lang) auf Deutsch und Englisch. Dazu der Hinweis, dass die
   Alraune-App nötig ist, mit Link zum Download.
8. **Review-Risiko:**
   - `nativeMessaging` und `tabs` führen zu genauerer Prüfung. Die Prüfer brauchen deshalb eine Anleitung, wie sie die
     Erweiterung ohne App sehen: Das Popup zeigt dann „Nicht eingerichtet“ mit Hilfe.
   - Vielleicht wollen sie auch eine Test-Version der App.
