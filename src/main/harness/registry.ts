// Liste aller Adapter, Erkennung (installiert/angemeldet) mit Cache.
// Tests können einzelne Adapter durch Fakes ersetzen (setAdapterForTests).
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { emitUi } from '../bus'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import { GeminiAdapter } from './gemini'
import { GrokAdapter } from './grok'
import { OpenCodeAdapter } from './opencode'
import { diffLogin } from './login'
import type { HarnessAdapter } from './types'
import { t as tr } from '@shared/i18n'

export const HARNESS_ORDER: HarnessId[] = [...HARNESS_IDS]

const builtin: Record<HarnessId, HarnessAdapter> = {
  'claude-code': new ClaudeCodeAdapter(),
  codex: new CodexAdapter(),
  gemini: new GeminiAdapter(),
  opencode: new OpenCodeAdapter(),
  grok: new GrokAdapter()
}
const overrides = new Map<HarnessId, HarnessAdapter>()

export function getAdapter(id: HarnessId): HarnessAdapter {
  const a = overrides.get(id) ?? builtin[id]
  if (!a) throw new Error(tr('Unknown harness: {harness}', { harness: id }))
  return a
}

/** Nur für Tests: Adapter ersetzen (null = wieder Standard). */
export function setAdapterForTests(id: HarnessId, adapter: HarnessAdapter | null): void {
  if (adapter) overrides.set(id, adapter)
  else overrides.delete(id)
  cache = null
}

let cache: HarnessInfo[] | null = null
let pending: Promise<HarnessInfo[]> | null = null

async function detectOne(id: HarnessId): Promise<HarnessInfo> {
  try {
    return await getAdapter(id).detect()
  } catch (err) {
    return {
      id,
      label: HARNESS_LABELS[id],
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'error',
      detail: tr('Detection failed: {error}', { error: (err as Error).message }),
      models: []
    }
  }
}

/** Erkennung neu ausführen (parallel), Cache füllen, Oberfläche benachrichtigen. */
export function refreshHarnesses(): Promise<HarnessInfo[]> {
  if (pending) return pending
  pending = Promise.all(HARNESS_ORDER.map(detectOne))
    .then((list) => {
      cache = list
      emitUi({ type: 'harness.updated' })
      return list
    })
    .finally(() => {
      pending = null
    })
  return pending
}

/** Liste aus dem Cache (erkennt beim ersten Aufruf). */
export async function listHarnesses(): Promise<HarnessInfo[]> {
  return cache ?? refreshHarnesses()
}

/**
 * Nur einzelne Harnesses neu erkennen (z. B. solange eine Login-Karte sichtbar ist).
 * Ergebnis wird in den Cache übernommen; harness.updated nur, wenn sich etwas geändert hat.
 */
export async function recheckHarnesses(ids: HarnessId[]): Promise<{ list: HarnessInfo[]; changed: HarnessId[]; loggedIn: HarnessId[] }> {
  const prev = await listHarnesses()
  const wanted = HARNESS_ORDER.filter((id) => ids.includes(id))
  const fresh = await Promise.all(wanted.map(detectOne))
  const before = prev.filter((h) => wanted.includes(h.id))
  const { changed, loggedIn } = diffLogin(before, fresh)
  const base = cache ?? prev
  cache = base.map((h) => fresh.find((f) => f.id === h.id) ?? h)
  if (changed.length) emitUi({ type: 'harness.updated' })
  return { list: cache, changed, loggedIn }
}

/** Letzter bekannter Stand ohne zu warten (null = noch nicht erkannt). */
export function cachedHarness(id: HarnessId): HarnessInfo | null {
  return cache?.find((h) => h.id === id) ?? null
}
