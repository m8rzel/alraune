// Modell-Logo hängt an Harness bzw. Anbieter, nicht an einer Liste bekannter Modellnamen (Anlass: „fable“ ohne Zeichen).
import { describe, expect, it } from 'vitest'
import { modelBrandId } from '../src/renderer/src/lib/model-brand'

const ICONS = new Set(['claude-code', 'claude', 'codex', 'openai', 'gemini', 'opencode', 'ollama', 'grok', 'xai', 'openrouter'])
const brand = (m: string, h?: string) => modelBrandId(m, h, (id) => ICONS.has(id))

describe('Modell-Logo', () => {
  it('jedes Modell einer Ein-Anbieter-Harness hat deren Zeichen – auch neue und frei eingetragene', () => {
    for (const m of ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'irgendwas-neues']) expect(brand(m, 'claude-code')).toBe('claude')
    for (const m of ['gpt-5.6-luna', 'kuenftig-x']) expect(brand(m, 'codex')).toBe('openai')
    expect(brand('neues-modell', 'gemini')).toBe('gemini')
  })

  it('mehrere Anbieter: Präfix bzw. Name, sonst das Zeichen der Harness – nie leer', () => {
    expect(brand('anthropic/claude-fable-5-2', 'opencode')).toBe('claude')
    expect(brand('openrouter/meta/llama', 'opencode')).toBe('openrouter')
    expect(brand('google/gemini-3', 'opencode')).toBe('gemini')
    expect(brand('ganz/unbekannt', 'opencode')).toBe('opencode')
    expect(brand('grok-5', 'grok')).toBe('grok')
    expect(brand('fable', 'opencode')).toBe('claude')
    expect(brand('etwas', 'grok')).toBe('grok')
  })

  it('ohne Harness: nur aus dem Namen', () => {
    expect(brand('fable')).toBe('claude')
    expect(brand('gpt-5')).toBe('openai')
    expect(brand('unbekannt')).toBeNull()
  })
})
