// Availability of the harnesses for the router.
// Source 1: an explicitly set provider (setHarnessInfoProvider, e.g. from the harness module).
// Source 2: the harness registry of the thread module (src/main/harness/registry.ts), robust via import.meta.glob –
//           if the file is missing, the glob yields nothing and the build doesn't break.
// If both are missing, all harnesses count as available.
// Limits are reported by markHarnessLimited (e.g. from a 'limit' HarnessEvent or routing_feedback).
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

/** Harness → time (ms) until which it counts as limited. */
const limitedUntil = new Map<HarnessId, number>()

export function markHarnessLimited(h: HarnessId, until?: string | number): void {
  const t = typeof until === 'string' ? Date.parse(until) : typeof until === 'number' ? until : NaN
  limitedUntil.set(h, Number.isFinite(t) ? t : Date.now() + 60 * 60 * 1000)
}
/** Harnesses that only run locally (OpenCode starts its server itself), blocked for remote work locations. */
export const LOCAL_ONLY_HARNESSES: HarnessId[] = ['opencode']
export function availabilityForLocation(av: HarnessAvailability, location: string | null | undefined, remote?: RemoteHarnessStatus[] | null): HarnessAvailability {
  const kind = (location || 'local').split(':')[0]
  if (kind === 'local') return av
  const out: HarnessAvailability = { ...av }
  // SSH: the state last checked on the target (installed/signed in) replaces the local one; limits stay (apply per account)
  for (const r of remote ?? []) {
    if (av[r.harness]?.reason === 'limit') continue
    if (!r.installed) out[r.harness] = { available: false, reason: 'not_installed', detail: r.detail ?? t('not installed on the target') }
    else if (r.loggedIn === false) out[r.harness] = { available: false, reason: 'not_logged_in', detail: r.detail ?? t('not signed in on the target') }
    else out[r.harness] = { available: true }
  }
  for (const h of LOCAL_ONLY_HARNESSES) out[h] = { available: false, reason: 'error', detail: t('only runs locally so far') }
  return out
}

/** Until when the harness counts as limited (ms), null = not limited. */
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

/** Names under which the harness registry might export its list. */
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
