// Liste aller Adapter, Erkennung (installiert/angemeldet) mit Cache.
// Tests können einzelne Adapter durch Fakes ersetzen (setAdapterForTests).
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { emitUi } from '../bus'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import { GeminiAdapter } from './gemini'
import { OpenCodeAdapter } from './opencode'
import type { HarnessAdapter } from './types'

export const HARNESS_ORDER: HarnessId[] = [...HARNESS_IDS]

const builtin: Record<HarnessId, HarnessAdapter> = {
  'claude-code': new ClaudeCodeAdapter(),
  codex: new CodexAdapter(),
  gemini: new GeminiAdapter(),
  opencode: new OpenCodeAdapter()
}
const overrides = new Map<HarnessId, HarnessAdapter>()

export function getAdapter(id: HarnessId): HarnessAdapter {
  const a = overrides.get(id) ?? builtin[id]
  if (!a) throw new Error(`Unbekannte Harness: ${id}`)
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
      detail: `Erkennung fehlgeschlagen: ${(err as Error).message}`,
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

/** Letzter bekannter Stand ohne zu warten (null = noch nicht erkannt). */
export function cachedHarness(id: HarnessId): HarnessInfo | null {
  return cache?.find((h) => h.id === id) ?? null
}
