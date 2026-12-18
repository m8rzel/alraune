// Anbieter-Symbol zu einem Modell. Das Zeichen hängt an der Harness bzw. am Anbieter, nicht an einer Liste bekannter
// Modellnamen: Bei Harnesses mit nur einem Anbieter (Claude Code, Codex, Gemini) hat jedes Modell dessen Zeichen – auch
// künftige und frei eingetragene. Bei Harnesses mit mehreren Anbietern (OpenCode, Grok Build über Router) zählt das
// Präfix („anthropic/…“, „openrouter/…“) bzw. der Name, sonst das Zeichen der Harness. Nie leer, wenn die Harness bekannt ist.

/** Harness → Anbieter, wenn sie nur Modelle eines Anbieters anbietet. */
const SINGLE_VENDOR: Record<string, string> = { 'claude-code': 'claude', codex: 'openai', gemini: 'gemini' }

const PREFIX: Record<string, string> = {
  openrouter: 'openrouter',
  ollama: 'ollama',
  xai: 'grok',
  anthropic: 'claude',
  google: 'gemini',
  'google-vertex': 'gemini',
  openai: 'openai'
}

/** Nur aus dem Modellnamen (Präfix vor „/“, sonst Namensmuster); null, wenn nichts passt. */
function fromName(model: string): string | null {
  const m = model.toLowerCase().trim()
  const prefix = m.includes('/') ? m.split('/')[0] : ''
  if (prefix && PREFIX[prefix]) return PREFIX[prefix]
  if (/(^|\/)grok/.test(m)) return 'grok'
  if (/(^|\/)(claude|opus|sonnet|haiku|fable)/.test(m)) return 'claude'
  if (/(^|\/)gemini/.test(m)) return 'gemini'
  if (/(^|\/)(gpt|o\d|codex)/.test(m)) return 'openai'
  return null
}

/**
 * Symbol-ID (Schlüssel in BRAND_ICONS) für ein Modell. Mit Harness: deren Anbieter bzw. deren eigenes Zeichen als Rückfall.
 * `known` prüft, ob es zur ID ein Symbol gibt (BRAND_ICONS), damit die Funktion ohne React testbar bleibt.
 */
export function modelBrandId(model: string, harness: string | null | undefined, known: (id: string) => boolean): string | null {
  if (harness && SINGLE_VENDOR[harness]) return SINGLE_VENDOR[harness]
  const byName = fromName(model)
  if (byName && known(byName)) return byName
  if (harness && known(harness)) return harness
  return byName
}
