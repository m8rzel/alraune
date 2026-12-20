# Mitmachen

Danke, dass du Alraune verbessern willst. Issues und Pull Requests sind willkommen.

## Bevor du anfängst

- **Fehler:** ein Issue mit Schritten zum Nachstellen, macOS-Version, Alraune-Version und
  betroffener Harness.
- **Größere Änderungen:** bitte zuerst ein Issue, damit wir die Richtung absprechen, bevor du Zeit
  investierst.
- **Sicherheitslücken:** nicht als Issue, siehe [`SECURITY.md`](SECURITY.md).

## Entwickeln

```bash
npm install
npm run dev
```

Vor einem Pull Request:

```bash
npm run typecheck
npm test
npm run build
```

Für den Sync-Server unter `server/` entsprechend `npm ci`, `npm run typecheck` und `npm test`
in diesem Ordner. Architektur und Regeln stehen in [`docs/ARCHITEKTUR.md`](docs/ARCHITEKTUR.md).

Wichtig:

- Interne Kennungen bleiben `leitstand` (Datenordner, Schlüsselbund, Bundle-Kennung), sonst
  verlieren bestehende Installationen ihre Daten und gespeicherten Geheimnisse.
- Keine eigene Kryptografie: nur die vorhandenen Bausteine aus `packages/protocol`.
- Tests laufen gegen eine Ersatz-Harness (`scripts/fake-harness`), nie gegen echte Konten.

## Lizenz deiner Beiträge

Jeder Teil steht unter seiner eigenen Lizenz:

| Ordner | Lizenz |
|---|---|
| alles außer `server/` (App, `packages/protocol`, `mobile/`, Doku) | Apache 2.0 (`LICENSE`) |
| `server/` | AGPL 3.0 (`server/LICENSE`) |

Mit einem Beitrag stellst du ihn unter die Lizenz des Ordners, in dem er landet.

### Developer Certificate of Origin (alle Beiträge)

Bitte zeichne jeden Commit mit `git commit -s` ab. Damit bestätigst du das
[Developer Certificate of Origin 1.1](https://developercertificate.org/): Du hast das Recht, den
Beitrag unter der Lizenz des Projekts einzureichen. Die Zeile sieht so aus:

```
Signed-off-by: Vorname Nachname <adresse@example.com>
```

### Contributor License Agreement (nur `server/`)

Für Änderungen unter `server/` brauchen wir zusätzlich deine Zustimmung zum
[Contributor License Agreement](CLA.md). Es erlaubt dem Projekt, den Server-Code neben der AGPL
auch unter anderen Bedingungen anzubieten, zum Beispiel für Firmen, die die AGPL nicht nutzen
können. Dein Beitrag bleibt dabei immer auch unter der AGPL verfügbar. Ein Bot fragt dich beim
ersten Pull Request danach; zustimmen geht mit einem Kommentar.

## Verhalten

Es gilt der [Verhaltenskodex](CODE_OF_CONDUCT.md).
