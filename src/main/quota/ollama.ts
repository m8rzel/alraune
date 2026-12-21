// Erkennung von Ollama (lokale Modelle für OpenCode). Installiert und startet nichts.
import type { OllamaStatus } from '@shared/api/phase2'
import { findBinary } from '../harness/util'
import { t, tn } from '@shared/i18n'

export const OLLAMA_BASE = process.env.OLLAMA_HOST ? `http://${process.env.OLLAMA_HOST.replace(/^https?:\/\//, '')}` : 'http://127.0.0.1:11434'
const CACHE_MS = 30_000

let cache: { at: number; value: OllamaStatus } | null = null

/** Antwort von /api/tags in Chat- und Nur-Embedding-Modelle aufteilen. */
export function splitOllamaModels(tags: unknown): { models: string[]; embeddingOnly: string[] } {
  const list = (tags as { models?: Array<{ name?: string; model?: string; capabilities?: string[] }> })?.models ?? []
  const models: string[] = []
  const embeddingOnly: string[] = []
  for (const m of list) {
    const name = m.name ?? m.model
    if (!name) continue
    const caps = Array.isArray(m.capabilities) ? m.capabilities : null
    if (caps && caps.includes('embedding') && !caps.includes('completion')) embeddingOnly.push(name)
    else models.push(name)
  }
  return { models, embeddingOnly }
}

export async function ollamaStatus(force = false): Promise<OllamaStatus> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.value
  const installed = !!findBinary('ollama')
  let running = false
  let split = { models: [] as string[], embeddingOnly: [] as string[] }
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/tags`, { signal: AbortSignal.timeout(1500) })
    if (res.ok) {
      running = true
      split = splitOllamaModels(await res.json())
    }
  } catch {
    /* läuft nicht */
  }
  const detail = running
    ? split.models.length
      ? tn(split.models.length, 'Running · {count} model for OpenCode', 'Running · {count} models for OpenCode')
      : split.embeddingOnly.length
        ? t('Running, but only embedding models ({models}) – for chatting e.g. `ollama pull qwen3-coder`', { models: split.embeddingOnly.join(', ') })
        : t('Running, but only embedding models – for chatting e.g. `ollama pull qwen3-coder`')
    : installed
      ? t('Installed, but not started (`ollama serve`)')
      : t('Not installed')
  const value: OllamaStatus = { installed, running, baseUrl: OLLAMA_BASE, ...split, detail }
  cache = { at: Date.now(), value }
  return value
}

/** Letzter bekannter Stand ohne Netz (null = noch nie geprüft). */
export function cachedOllama(): OllamaStatus | null {
  return cache?.value ?? null
}

/** OpenCode-Provider-Block für Ollama (OpenAI-kompatible Schnittstelle unter /v1). */
export function ollamaProviderConfig(models: string[], baseUrl = OLLAMA_BASE): Record<string, unknown> {
  return {
    ollama: {
      npm: '@ai-sdk/openai-compatible',
      name: 'Ollama (local)',
      options: { baseURL: `${baseUrl}/v1` },
      models: Object.fromEntries(models.map((m) => [m, { name: m }]))
    }
  }
}
