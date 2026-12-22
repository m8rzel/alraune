// Model logo depends on the harness or provider, not on a list of known model names (occasion: "fable" without a mark).
import { describe, expect, it } from 'vitest'
import { modelBrandId } from '../src/renderer/src/lib/model-brand'

const ICONS = new Set(['claude-code', 'claude', 'codex', 'openai', 'gemini', 'opencode', 'ollama', 'grok', 'xai', 'openrouter'])
const brand = (m: string, h?: string) => modelBrandId(m, h, (id) => ICONS.has(id))

describe('Model logo', () => {
  it('every model of a single-provider harness has its mark – also new and freely entered ones', () => {
    for (const m of ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'irgendwas-neues']) expect(brand(m, 'claude-code')).toBe('claude')
    for (const m of ['gpt-5.6-luna', 'kuenftig-x']) expect(brand(m, 'codex')).toBe('openai')
    expect(brand('neues-modell', 'gemini')).toBe('gemini')
  })

  it('several providers: prefix or name, otherwise the harness\'s mark – never empty', () => {
    expect(brand('anthropic/claude-fable-5-2', 'opencode')).toBe('claude')
    expect(brand('openrouter/meta/llama', 'opencode')).toBe('openrouter')
    expect(brand('google/gemini-3', 'opencode')).toBe('gemini')
    expect(brand('ganz/unbekannt', 'opencode')).toBe('opencode')
    expect(brand('grok-5', 'grok')).toBe('grok')
    expect(brand('fable', 'opencode')).toBe('claude')
    expect(brand('etwas', 'grok')).toBe('grok')
  })

  it('without harness: only from the name', () => {
    expect(brand('fable')).toBe('claude')
    expect(brand('gpt-5')).toBe('openai')
    expect(brand('unbekannt')).toBeNull()
  })
})
