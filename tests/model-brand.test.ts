import { expect, it } from 'vitest'
import { BRAND_ICONS } from '../src/renderer/src/lib/brand-icons'
import { modelBrandId } from '../src/renderer/src/lib/model-brand'

it('every model carries the mark of its agent – also new and freely entered ones', () => {
  for (const m of ['fable', 'claude-opus-5-5', 'irgendwas-neues']) expect(modelBrandId(m, 'claude-code')).toBe('claude-code')
  expect(modelBrandId('gpt-5.6-luna', 'codex')).toBe('codex')
})

it('a model of another vendor in OpenCode is not shown as that vendor\'s agent', () => {
  for (const m of ['anthropic/claude-fable-5-2', 'openai/gpt-5', 'google/gemini-3', 'ganz/unbekannt']) expect(modelBrandId(m, 'opencode')).toBe('opencode')
})

it('services with a symbol of their own show it', () => {
  for (const s of ['openrouter', 'ollama']) {
    expect(modelBrandId(`${s}/meta/llama`, 'opencode')).toBe(s)
    expect(BRAND_ICONS[s]).toBeTruthy()
  }
  expect(modelBrandId('ollama', 'opencode')).toBe('opencode')
  expect(modelBrandId('fable')).toBeNull()
})
