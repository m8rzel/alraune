// Provider symbol for a model. The mark depends on the harness or the provider, not on a list of known
// model names: for harnesses with only one provider (Claude Code, Codex, Gemini) every model has that provider's mark – including
// future and freely entered ones. For harnesses with several providers (OpenCode, Grok Build via router) the
// prefix ("anthropic/…", "openrouter/…") or the name counts, otherwise the harness's mark. Never empty if the harness is known.

/** Harness → provider, if it only offers models from one provider. */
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

/** Only from the model name (prefix before "/", otherwise name pattern); null if nothing matches. */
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
 * Symbol ID (key in BRAND_ICONS) for a model. With harness: its provider or its own mark as fallback.
 * `known` checks whether there is a symbol for the ID (BRAND_ICONS), so the function stays testable without React.
 */
export function modelBrandId(model: string, harness: string | null | undefined, known: (id: string) => boolean): string | null {
  if (harness && SINGLE_VENDOR[harness]) return SINGLE_VENDOR[harness]
  const byName = fromName(model)
  if (byName && known(byName)) return byName
  if (harness && known(harness)) return harness
  return byName
}
