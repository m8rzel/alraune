// Verfügbarkeit der Harnesses für den Router.
// Quelle 1: ein ausdrücklich gesetzter Anbieter (setHarnessInfoProvider, z. B. aus dem Harness-Modul).
// Quelle 2: das Harness-Register des Thread-Moduls (src/main/harness/registry.ts), robust per import.meta.glob –
//           fehlt die Datei, liefert der Glob nichts und der Build bricht nicht.
// Fehlt beides, gelten alle Harnesses als verfügbar.
// Limits meldet markHarnessLimited (z. B. aus einem 'limit'-HarnessEvent oder routing_feedback).
import type { RemoteHarnessStatus } from '@shared/api/locations'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { availabilityFromInfos, type HarnessAvailability } from './router'
import { t } from '@shared/i18n'

declare global {
  interface ImportMeta {
    glob(pattern: string): Record<string, () => Promise<unknown>>
  }
}

type InfoProvider = () => HarnessInfo[] | Promise<HarnessInfo[]>
let provider: InfoProvider | null = null

export function setHarnessInfoProvider(fn: InfoProvider | null): void {
  provider = fn
}

/** Harness → Zeitpunkt (ms), bis zu dem sie als im Limit gilt. */
const limitedUntil = new Map<HarnessId, number>()

export function markHarnessLimited(h: HarnessId, until?: string | number): void {
  const t = typeof until === 'string' ? Date.parse(until) : typeof until === 'number' ? until : NaN
  limitedUntil.set(h, Number.isFinite(t) ? t : Date.now() + 60 * 60 * 1000)
}
/** Harnesses, die nur lokal laufen (OpenCode startet seinen Server selbst), für entfernte Arbeitsorte sperren. */
export const LOCAL_ONLY_HARNESSES: HarnessId[] = ['opencode']
export function availabilityForLocation(av: HarnessAvailability, location: string | null | undefined, remote?: RemoteHarnessStatus[] | null): HarnessAvailability {
  const kind = (location || 'local').split(':')[0]
  if (kind === 'local') return av
  const out: HarnessAvailability = { ...av }
  // SSH: zuletzt am Ziel geprüfter Stand (installiert/angemeldet) ersetzt den lokalen; Limits bleiben (gelten je Konto)
  for (const r of remote ?? []) {
    if (av[r.harness]?.reason === 'limit') continue
    if (!r.installed) out[r.harness] = { available: false, reason: 'not_installed', detail: r.detail ?? t('not installed on the target') }
    else if (r.loggedIn === false) out[r.harness] = { available: false, reason: 'not_logged_in', detail: r.detail ?? t('not signed in on the target') }
    else out[r.harness] = { available: true }
  }
  for (const h of LOCAL_ONLY_HARNESSES) out[h] = { available: false, reason: 'error', detail: t('only runs locally so far') }
  return out
}

/** Bis wann die Harness im Limit gilt (ms), null = nicht im Limit. */
export function harnessLimitedUntil(h: HarnessId): number | null {
  const t = limitedUntil.get(h)
  if (t === undefined) return null
  if (t <= Date.now()) {
    limitedUntil.delete(h)
    return null
  }
  return t
}
export function clearHarnessLimit(h?: HarnessId): void {
  if (h) limitedUntil.delete(h)
  else limitedUntil.clear()
}
function limitedNow(): HarnessId[] {
  const now = Date.now()
  const out: HarnessId[] = []
  for (const [h, t] of limitedUntil) {
    if (t > now) out.push(h)
    else limitedUntil.delete(h)
  }
  return out
}

/** Namen, unter denen das Harness-Register seine Liste exportieren könnte. */
const CANDIDATE_EXPORTS = ['listHarnessInfos', 'getHarnessInfos', 'listHarnesses', 'detectHarnesses', 'detectAll', 'getHarnessList']

async function fromRegistry(): Promise<HarnessInfo[] | null> {
  const mods = import.meta.glob('../harness/registry.ts')
  const load = Object.values(mods)[0]
  if (!load) return null
  const mod = (await load()) as Record<string, unknown>
  for (const name of CANDIDATE_EXPORTS) {
    const fn = mod[name]
    if (typeof fn === 'function') {
      const res = await (fn as () => unknown)()
      if (Array.isArray(res)) return res as HarnessInfo[]
    }
  }
  return null
}

export async function getHarnessAvailability(): Promise<HarnessAvailability> {
  let infos: HarnessInfo[] | null = null
  try {
    infos = provider ? await provider() : await fromRegistry()
  } catch (err) {
    console.warn('[routing] Harness availability not readable, assuming all are available:', err)
  }
  return availabilityFromInfos(infos ?? [], limitedNow())
}
