// List of all adapters, detection (installed/signed in) with cache.
// Tests can replace individual adapters with fakes (setAdapterForTests).
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { harnessInfoFor } from '@shared/harness-pick'
import { emitUi } from '../bus'
import { ClaudeCodeAdapter } from './claude-code'
import { CodexAdapter } from './codex'
import { GeminiAdapter } from './gemini'
import { GrokAdapter } from './grok'
import { OpenCodeAdapter } from './opencode'
import { MAIN_ACCOUNT, supportsAccounts, type HarnessAccountInfo } from '@shared/api/harness-accounts'
import { accountLoginCommand, defaultAccount, extraAccounts, listAccounts, ownEntries } from './accounts'
import { diffLogin, LOGIN_COMMANDS } from './login'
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

/** Tests only: replace an adapter (null = back to default). */
export function setAdapterForTests(id: HarnessId, adapter: HarnessAdapter | null): void {
  if (adapter) overrides.set(id, adapter)
  else overrides.delete(id)
  cache = null
}

let cache: HarnessInfo[] | null = null
let pending: Promise<HarnessInfo[]> | null = null

/** Adds the state of every account; the fields outside then describe the default account. */
async function withAccounts(main: HarnessInfo): Promise<HarnessInfo> {
  const id = main.id
  if (!main.installed || !supportsAccounts(id) || !extraAccounts(id).length) return main
  const def = defaultAccount(id)
  const infos = new Map<string, HarnessInfo>()
  const accounts = await Promise.all(
    listAccounts(id).map(async ({ id: accountId, label, dir }): Promise<HarnessAccountInfo> => {
      const info = dir ? await getAdapter(id).detect({ id: accountId, dir }).catch((err: Error): HarnessInfo => ({ ...main, loggedIn: null, plan: null, email: null, status: 'error', detail: err.message })) : main
      infos.set(accountId, info)
      return {
        id: accountId,
        label,
        isDefault: accountId === def,
        status: info.status,
        loggedIn: info.loggedIn,
        plan: info.plan,
        email: info.email ?? null,
        loginCommand: dir ? accountLoginCommand(id, dir) : LOGIN_COMMANDS[id].command,
        ownFiles: dir ? ownEntries(id, dir) : []
      }
    })
  )
  const shown = def === MAIN_ACCOUNT ? main : infos.get(def)!
  const signedOut = shown !== main && shown.status === 'not_logged_in'
  return {
    ...main,
    loggedIn: shown.loggedIn,
    plan: shown.plan,
    email: shown.email,
    status: shown.status,
    models: shown.models,
    detail: signedOut ? tr('The account “{account}” is not signed in', { account: accounts.find((a) => a.id === def)!.label }) : shown.detail,
    accounts
  }
}

/**
 * State of a harness as seen by one account (coordinator, thread, project). Without several accounts: the harness itself.
 */
export function cachedHarnessFor(id: HarnessId, accountId: string): HarnessInfo | null {
  const info = cachedHarness(id)
  return info && harnessInfoFor(info, accountId)
}

async function detectOne(id: HarnessId): Promise<HarnessInfo> {
  try {
    return await withAccounts(await getAdapter(id).detect())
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

/** Re-run detection (in parallel), fill the cache, notify the UI. */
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

/** List from the cache (detects on first call). */
export async function listHarnesses(): Promise<HarnessInfo[]> {
  return cache ?? refreshHarnesses()
}

/**
 * Re-detect only individual harnesses (e.g. while a login card is visible).
 * The result is taken into the cache; harness.updated only if something changed.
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

/** Last known state without waiting (null = not yet detected). */
export function cachedHarness(id: HarnessId): HarnessInfo | null {
  return cache?.find((h) => h.id === id) ?? null
}
