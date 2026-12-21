# Marken und Logos in Alraune

## Harness- und Anbieter-Logos

Die Symbole stehen erzeugt in `src/renderer/src/lib/brand-icons.ts` (nur das statische SVG-Markup, kein
npm-Paket zur Laufzeit). Quellen sind zwei gepflegte Icon-Pakete, die die Symbole aus den offiziellen
Marken-Seiten und Repositories der Anbieter übernehmen:

- **@lobehub/icons-static-svg 1.107.0** (MIT, <https://github.com/lobehub/lobe-icons>) für KI-Anbieter
- **simple-icons 16.41.0** (CC0 1.0, <https://simpleicons.org>) für GitHub, Docker, Tailscale, OpenRouter

| ID | Marke | Paket: Symbol | Darstellung |
|---|---|---|---|
| `claude-code` | Claude Code (Anthropic) | lobehub: `claudecode-color` | Markenfarbe #D97757 |
| `claude` | Claude (Anthropic) | lobehub: `claude-color` | Markenfarbe #D97757 |
| `codex` | Codex (OpenAI) | lobehub: `codex` | einfarbig, Textfarbe |
| `openai` | OpenAI | lobehub: `openai` | einfarbig, Textfarbe |
| `gemini` | Google Gemini | lobehub: `gemini-color` | Originalverlauf |
| `opencode` | OpenCode | lobehub: `opencode` | einfarbig, Textfarbe |
| `ollama` | Ollama | lobehub: `ollama` | einfarbig, Textfarbe |
| `grok` | Grok (xAI) | lobehub: `grok` | einfarbig, Textfarbe |
| `xai` | xAI | lobehub: `xai` | einfarbig, Textfarbe |
| `openrouter` | OpenRouter | simple-icons: `openrouter` | Markenfarbe |
| `github` | GitHub | simple-icons: `github` | einfarbig, Textfarbe |
| `docker` | Docker | simple-icons: `docker` | Markenfarbe |
| `tailscale` | Tailscale | simple-icons: `tailscale` | einfarbig, Textfarbe |

Einfarbige Marken (Schwarz) werden in der Textfarbe gezeichnet, damit sie in Hell und Dunkel lesbar
bleiben; mehrfarbige Symbole bleiben unverändert. Logos werden nicht verzerrt. Wo sie erscheinen:
Harness-Wahl im Eingabefeld (mit Anbieter-Symbol je Modell), Thread-Karten und -Badges, Routing,
Harnesses & Abos mit Login-Karten und Kontingenten, Einrichtung, Bibliothek-Quelle, Arbeitsort Docker,
Tailscale-Geräte bei SSH.

Neu erzeugen: beide Pakete per `npm pack` in einen Ordner holen, entpacken (als `lobe/` und `si/`) und
`node scripts/gen-brand-icons.cjs <ordner>` laufen lassen; das ersetzt `brand-icons.ts` ganz.

## Wichtig vor einer Weitergabe

CC0 (simple-icons) und MIT (lobe-icons) betreffen nur das Urheberrecht an den SVG-Daten; MIT verlangt bei einer Weitergabe den Lizenzhinweis von lobe-icons. **Markenrechte bleiben bei den Anbietern**
(Anthropic, Google, OpenAI, xAI, OpenCode, Ollama, OpenRouter, GitHub, Docker, Tailscale); simple-icons weist in seinem `DISCLAIMER.md` ausdrücklich
darauf hin; lobe-icons ebenso. Alraune ist für den privaten Gebrauch gedacht; solange es dabei bleibt, ist das unkritisch. **Bevor die App
weitergegeben, veröffentlicht oder verkauft wird, sind die Markenrichtlinien der jeweiligen Anbieter zu
prüfen** – insbesondere, ob die Logos in einem fremden Produkt zur Kennzeichnung der Anbindung genutzt
werden dürfen und welche Mindestabstände, Farben und Hinweise vorgeschrieben sind.

## App-Identität: Alraune

Die App heißt **Alraune** (Entscheidung vom 18.12.2026; davor „Konrad“ ab 17.12.2026, ursprünglich „Leitstand“). Zeichen ist
**K1**, der Knoten aus drei Schlaufen in der Originalfassung (Design-Canvas „Namen und Logos“, Seite
„Knoten & Blende“, Wahl vom 18.12.2026, von Marcel am selben Tag als endgültig bestätigt). Layout und Bedienung orientieren sich weiter an claude.ai; ein
Claude- oder Anthropic-Logo wird nicht als App-Identität verwendet.

### Zeichen K1

- **Quelle:** `build/brand/konrad-k1.svg`, unverändert aus dem Canvas. Im Code: `src/shared/brand.ts`
  (`MARK_PATHS`), gezeichnet von `BrandMark` (`src/renderer/src/components/BrandMark.tsx`).
- **Bauplan:** viewBox 120 × 120. Ein geschlossener Faden (Strichbreite 11, runde Ecken) kreuzt sich
  dreimal; an jeder Kreuzung liegt ein Strang oben. Der untere Strang bekommt dort eine Lücke (Breite 20,
  stumpfe Enden), das obere Stück wird darüber neu gezeichnet – etwas länger als die Lücke
  (`MARK_OVER_INK`), damit an den Enden keine Haarlinie bleibt.
- **Farbe:** Nur Tinte `#111113` und Weiß, keine Akzentfarbe. In der Oberfläche läuft das Zeichen in
  `currentColor` mit echt durchsichtigen Lücken (SVG-Maske), stimmt also in Hell und Dunkel von selbst und
  ist zugleich die einfarbige Fassung.
- **Schutzraum:** rundum mindestens ein Viertel der Zeichenhöhe frei (bei 20 px also 5 px). Nicht drehen,
  nicht verzerren, keine Konturen, Schatten oder Verläufe ins Zeichen.
- **Mindestgröße:** Zeichen ab 16 px, App-Icon ab 32 px.

### Wortmarke

„Alraune“ in **Space Grotesk**, Schnitt 600, Laufweite −2,5 %, lokal eingebettet über
`@fontsource-variable/space-grotesk` (kein Laden aus dem Netz; CSS-Variable `--font-brand`). Lockup:
Zeichen links, etwa 1,15 × Schriftgröße hoch, Abstand ein Drittel der Schriftgröße (`BrandLockup`).
Seitenleiste, Einrichtung und Über-Dialog nutzen das Lockup; Startseite und Chat das Zeichen allein.

### Schriften

Alle Schriften liegen lokal im Paket (Fontsource, als woff2 in `out/renderer` gebündelt), nichts wird zur
Laufzeit geladen. Alle stehen unter der **SIL Open Font License 1.1**; die Lizenztexte liegen in
`build/licenses/fonts/` und gehen über `extraResources` als `Contents/Resources/licenses/fonts/` mit in die App.

| Rolle | Schrift | Paket | CSS-Variable / Klasse |
|---|---|---|---|
| Überschriften | Space Grotesk 500, Laufweite −2 bis −3 %, Stufen 64/40/28/20 | `@fontsource-variable/space-grotesk` | `--font-display`, `.title-64/40/28/20` |
| Wortmarke | Space Grotesk 600 | (dieselbe) | `--font-brand` |
| Oberfläche, Fließtext | Inter 400/500, 14–15 px | `@fontsource-variable/inter` | `--font-sans` |
| Harness-Namen, kurze Labels, Zeitstempel | Space Mono | `@fontsource/space-mono` | `--font-label`, `.label-mono` |
| Codeblöcke, Terminal | JetBrains Mono | `@fontsource-variable/jetbrains-mono` | `--font-mono` |

Newsreader und Inter Tight sind entfernt.

### Farben

Neutrale Graustufen, **ein** Akzent. Alle Werte stehen als Tokens in `src/renderer/src/styles.css`
(`--c-*`, in Tailwind als `bg-surface`, `text-muted`, `border-line` …); ältere feste Farbklassen leitet
`theme-legacy.css` auf die Tokens um.

| Rolle | Hell | Dunkel |
|---|---|---|
| Hintergrund | `#FFFFFF` | `#1B1B1E` |
| Seitenleiste | `#F5F5F6` | `#161619` |
| Fläche | `#F5F5F6` | `#232327` |
| Erhöht | `#F0F0F2` | `#2B2B30` |
| Linie | `#E2E2E5` | `#35353B` |
| Text | `#111113` | `#EDEDEF` |
| Text gedämpft | `#5F5F67` | `#A3A3AB` |

- **Akzent Signalblau `#3E63FF`** mit weißer Schrift (Kontrast 4,7:1), nur für Hauptknopf, aktive Auswahl,
  Fokusring und Links. Als Text/Link im Dunkeln `#7B93FF` (6,9:1), weil `#3E63FF` dort nur 4,1:1 hätte.
- **Status** als Punkt/Fläche: läuft `#2FBF71`, wartet `#F5A524` (Schrift darauf `#111113`), Fehler `#F0524F`.
  Als Textfarbe im Hellen dunklere Töne derselben Farbe (`#177A45`, `#9A5B00`, `#BF2B28`, je ≥ 5:1 auf Weiß).
- Das Logo bleibt Tinte/Weiß. Harness-Farben (z. B. das Orange von Claude Code) sind Markenfarben der
  Anbieter und bleiben; ebenso die frei wählbaren Projekt- und Board-Farben.

### App-Icon

`build/icon.icns` (16–1024 px, jeweils auch doppelt) aus `scripts/make-icon.cjs`
(`npx electron scripts/make-icon.cjs`). Kachel nach macOS-Raster: 824 px Fläche auf 1024 px,
Eckenradius 27/120, leichter Schatten.

| Fassung | Fläche | Knoten | Skalierung |
|---|---|---|---|
| Dunkel (Standard, macOS) | `#111113` | Weiß | 0,6 um die Mitte |
| Hell (Ablage, Doku) | Weiß | `#111113` | 0,66 |

Bei 32 px wird der Knoten optisch auf 0,7, bei 16 px auf 0,82 gezogen, damit er lesbar bleibt.
Ablagen: `build/brand/konrad-icon-dark.{svg,png}`, `konrad-icon-light.{svg,png}`, `build/icon.png`
(1024 px, auch Dock-Symbol im Entwicklungsmodus).

### Name an einer Stelle

`PRODUCT_NAME` in `src/shared/brand.ts` trägt Fenstertitel, App-Menü, Über-Dialog, Seitenleiste,
Mitteilungen, OAuth-Anmeldung und alle Fließtexte der App (auch die Texte an Harnesses); `productName` in
`electron-builder.yml` den Bundle-Namen. `tests/brand.test.ts` hält fest, dass im Code (`src/**/*.ts(x)`) weder
„Leitstand“ noch „Konrad“/„Alraune“ als fester Text steht.

Bei einer weiteren Umbenennung außer `PRODUCT_NAME` von Hand mitziehen:
- `electron-builder.yml`: `productName` und die drei `NS*UsageDescription`
- `native/dictation/Info.plist`: `CFBundleName` und die beiden Rechte-Texte
- `src/renderer/index.html`: `<title>` (nur bis zum Start sichtbar, danach setzt `main.tsx` ihn aus `PRODUCT_NAME`)
- `scripts/check-first-start.cjs`: Pfad zur App
- `BLOCKED_APP_NAMES` in `src/main/accessibility/app-control.ts`: neuen Namen ergänzen, alte behalten
- Doku (README, docs/)
Der Dateiname `build/brand/konrad-k1.svg` bleibt (intern).

### Was intern weiter „leitstand“ heißt (bewusst)

Damit kein Nutzerstand und keine erteilte Berechtigung verloren geht:

- Electron-Name `INTERNAL_NAME = 'leitstand'` (klein wie bisher `name` in package.json) und damit der Schlüsselbund-Eintrag
  „leitstand Safe Storage“ – groß geschrieben entstünde ein neuer Schlüssel, gespeicherte Connector-Geheimnisse wären verloren.
  Der Datenordner heißt seit 0.2 `~/Library/Application Support/Alraune` (`DATA_FOLDER_NAME`); der alte Ordner `leitstand`
  wird beim ersten Start kopiert, geprüft und bleibt als Sicherung liegen (`src/main/user-data-migration.ts`).
  Interne Bezeichner wie die Partition `persist:leitstand-browser`, der MCP-Servername `leitstand` und `.leitstand`-Ordner
  bleiben – eine Umbenennung hätte Anmeldungen bzw. Harness-Einstellungen gekostet.
- Bundle-Kennung `io.spacelane.leitstand` (Mikrofon, Spracherkennung, Bedienungshilfen hängen daran)
- Umgebungsvariablen `LEITSTAND_*`, Projektordner `.leitstand/`, Protokolle `leitstand-artifact:` und
  `leitstand-attachment:`, MCP-Servername `leitstand` (Werkzeuge `mcp__leitstand__*`)
- Gerätewechsel-Protokoll (`/leitstand/…`, `x-leitstand`), Standardordner `~/Leitstand-Projekte` am Ziel
- Diktat-Helfer `leitstand-dictation`, Paketname `leitstand`, Repo-Ordner `~/Projekte/leitstand`
- Git-Identität der internen Prüf-Commits beim Übernehmen („Leitstand-Probe“, nie im Projekt sichtbar)
