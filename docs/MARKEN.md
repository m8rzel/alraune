# Marken und Logos in Leitstand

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
darauf hin; lobe-icons ebenso. Leitstand ist für den privaten Gebrauch gedacht; solange es dabei bleibt, ist das unkritisch. **Bevor die App
weitergegeben, veröffentlicht oder verkauft wird, sind die Markenrichtlinien der jeweiligen Anbieter zu
prüfen** – insbesondere, ob die Logos in einem fremden Produkt zur Kennzeichnung der Anbindung genutzt
werden dürfen und welche Mindestabstände, Farben und Hinweise vorgeschrieben sind.

## App-Identität

Name, Wortmarke und Symbol der App bleiben **„Leitstand“**. Layout und Bedienung orientieren sich an
claude.ai; ein Claude- oder Anthropic-Logo wird nicht als App-Identität verwendet.
