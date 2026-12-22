// Live artifacts (stage 4), capability ask: short, memoryless answers via the viewer's harness.
// Without tools, without MCP, without a stored session (Adapter.sample, so far only Claude Code), with consent per
// person, limits per page and cancellation. Always runs on this Mac, no matter where the project otherwise works.
import type { AskMessage, RuntimePush } from '@shared/api/runtime'
import type { HarnessId } from '@shared/types'
import { getRepo } from '../context'
import { resolveAccount, runAccount } from '../harness/accounts'
import { cachedHarnessFor, getAdapter } from '../harness/registry'
import type { HarnessRun } from '../harness/types'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { t } from '@shared/i18n'

export const ASK_LIMITS = {
  /** Eingabe gesamt (Nachrichten + Systemanweisung), Zeichen */
  inputChars: 32_000,
  /** Answer: after this it is cut off and truncated is reported */
  outputChars: 32_000,
  perMinute: 6,
  perDay: 60,
  /** all pages together on this device */
  devicePerDay: 200,
  timeoutMs: 120_000,
  messages: 40
}

/** Harnesses that can guarantee short answers without tools (order = precedence) */
const ASK_HARNESSES: HarnessId[] = ['claude-code']

const BASE_SYSTEM = [
  'You answer a request from a web page (live artifact) for the person who is viewing it right now.',
  'You have no tools, no file access and no memory: everything you need is in the request.',
  'Reply only with the requested content, without preamble. If the page asks for JSON, reply only with valid JSON.'
].join(' ')

export function askAvailability(projectId: string): { harness: HarnessId | null; reason: string | null } {
  for (const id of ASK_HARNESSES) {
    if (!getAdapter(id).sample) continue
    const info = cachedHarnessFor(id, resolveAccount(id, { projectId, local: true }).accountId)
    if (info && (!info.installed || info.loggedIn === false)) continue
    if (harnessPolicyBlock(getRepo(), projectId, id)) return { harness: null, reason: t('Your organization doesn’t allow this harness in this project') }
    return { harness: id, reason: null }
  }
  return { harness: null, reason: t('Short answers need Claude Code on this Mac (installed and signed in)') }
}

interface Running {
  run: HarnessRun | null
  cancelled: boolean
}

const running = new Map<string, Running>()
/** Timestamps of the runs in the last 24 h per page – in the settings, so a restart doesn't lift the limit */
const HISTORY_KEY = 'runtime.askHistory'

function readHistory(): Record<string, number[]> {
  const v = getRepo().getSetting<Record<string, number[]>>(HISTORY_KEY, {})
  return v && typeof v === 'object' ? v : {}
}

export function resetAskLimits(): void {
  getRepo().setSetting(HISTORY_KEY, {})
}

/** Checks the limits per page and device and counts the run; error text or null */
function takeSlot(artifactId: string, now: number): string | null {
  const all: Record<string, number[]> = {}
  for (const [k, list] of Object.entries(readHistory())) {
    const kept = (Array.isArray(list) ? list : []).filter((t) => typeof t === 'number' && now - t < 86_400_000 && t <= now + 60_000)
    if (kept.length) all[k] = kept
  }
  const day = all[artifactId] ?? []
  if (Object.values(all).reduce((n, l) => n + l.length, 0) >= ASK_LIMITS.devicePerDay) return t('At most {count} answers per day for all live pages', { count: ASK_LIMITS.devicePerDay })
  if (day.length >= ASK_LIMITS.perDay) return t('At most {count} answers per day for this page', { count: ASK_LIMITS.perDay })
  if (day.filter((t) => now - t < 60_000).length >= ASK_LIMITS.perMinute) return t('At most {count} answers per minute', { count: ASK_LIMITS.perMinute })
  all[artifactId] = [...day, now]
  getRepo().setSetting(HISTORY_KEY, all)
  return null
}

export type AskOutcome = { ok: true; text: string; truncated: boolean } | { ok: false; code: 'rate_limited' | 'too_large' | 'invalid_request' | 'not_granted' | 'cancelled' | 'timeout' | 'unavailable'; message: string; text?: string }

/** Messages → one task (the CLI gets one text); the last message must be from the user */
export function askPrompt(messages: AskMessage[]): string {
  if (messages.length === 1) return messages[0].content
  const before = messages
    .slice(0, -1)
    .map((m) => `[${m.role === 'user' ? 'User' : 'Answer'}]\n${m.content}`)
    .join('\n\n')
  return `Conversation so far:\n\n${before}\n\nNew message from the user:\n\n${messages[messages.length - 1].content}`
}

export function cleanAskMessages(raw: unknown): AskMessage[] | null {
  if (typeof raw === 'string') return raw.trim() ? [{ role: 'user', content: raw }] : null
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > ASK_LIMITS.messages) return null
  const out: AskMessage[] = []
  for (const m of raw as unknown[]) {
    const o = m as { role?: unknown; content?: unknown } | null
    if (!o || (o.role !== 'user' && o.role !== 'assistant') || typeof o.content !== 'string') return null
    out.push({ role: o.role, content: o.content })
  }
  return out[out.length - 1].role === 'user' ? out : null
}

/**
 * One run. key = instance + askId (for cancellation); push reports intermediate states (text = whole answer so far).
 * The broker checks consent beforehand.
 */
export async function runAsk(
  o: { artifactId: string; projectId: string; key: string; askId: string; messages: AskMessage[]; system?: string; now: number },
  push: (p: RuntimePush) => void
): Promise<AskOutcome> {
  const avail = askAvailability(o.projectId)
  if (!avail.harness) return { ok: false, code: 'not_granted', message: avail.reason ?? t('Not available') }
  const size = o.messages.reduce((n, m) => n + m.content.length, 0) + (o.system?.length ?? 0)
  if (size > ASK_LIMITS.inputChars) return { ok: false, code: 'too_large', message: t('Request too large (at most {count} characters)', { count: ASK_LIMITS.inputChars }) }
  // one answer per page at a time
  for (const k of running.keys()) if (k.startsWith(`${o.artifactId}\n`)) return { ok: false, code: 'rate_limited', message: t('An answer is already running for this page') }
  const slot = takeSlot(o.artifactId, o.now)
  if (slot) return { ok: false, code: 'rate_limited', message: slot }
  const key = `${o.artifactId}\n${o.key}`
  const state: Running = { run: null, cancelled: false }
  running.set(key, state)
  const system = o.system?.trim() ? `${BASE_SYSTEM}\n\nInstruction from the page:\n${o.system.trim()}` : BASE_SYSTEM
  let text = ''
  let truncated = false
  let timedOut = false
  let failure: string | null = null
  const timer = setTimeout(() => {
    timedOut = true
    void state.run?.stop()
  }, ASK_LIMITS.timeoutMs)
  timer.unref?.()
  try {
    const adapter = getAdapter(avail.harness)
    const run = adapter.sample!({ prompt: askPrompt(o.messages), system, account: runAccount(avail.harness, resolveAccount(avail.harness, { projectId: o.projectId, local: true }).accountId) })
    state.run = run
    if (state.cancelled) void run.stop()
    const emit = (delta: string) => push({ topic: 'ask.text', askId: o.askId, text, delta })
    for await (const ev of run.events) {
      if (ev.type === 'text') {
        const before = text
        text = ev.partial ? text + ev.text : ev.text
        if (text.length > ASK_LIMITS.outputChars) {
          text = text.slice(0, ASK_LIMITS.outputChars)
          truncated = true
          void run.stop()
        }
        if (text !== before) emit(text.startsWith(before) ? text.slice(before.length) : text)
      } else if (ev.type === 'result') {
        if (ev.isError) failure = ev.text || t('The harness replied with an error')
        else if (!truncated && ev.text) text = ev.text.slice(0, ASK_LIMITS.outputChars)
      } else if (ev.type === 'error' || ev.type === 'limit') failure = ev.message
    }
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e)
  } finally {
    clearTimeout(timer)
    running.delete(key)
  }
  if (state.cancelled) return { ok: false, code: 'cancelled', message: t('Canceled', undefined, 'ask'), ...(text ? { text } : {}) }
  if (timedOut) return { ok: false, code: 'timeout', message: t('No answer within {seconds} seconds', { seconds: ASK_LIMITS.timeoutMs / 1000 }), ...(text ? { text } : {}) }
  if (truncated) return { ok: true, text, truncated: true }
  if (failure) return { ok: false, code: 'unavailable', message: failure.slice(0, 300), ...(text ? { text } : {}) }
  return { ok: true, text, truncated: false }
}

/** Cancellation by the page (signal) or because the page closes */
export function cancelAsk(artifactId: string, key: string): boolean {
  const r = running.get(`${artifactId}\n${key}`)
  if (!r) return false
  r.cancelled = true
  void r.run?.stop()
  return true
}

/** Cancel all runs of a page instance */
export function cancelAsksOf(instance: string): void {
  for (const [k, r] of running) {
    if (k.split('\n')[1]?.startsWith(`${instance}:`)) {
      r.cancelled = true
      void r.run?.stop()
    }
  }
}
