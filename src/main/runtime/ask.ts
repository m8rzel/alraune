// Live-Artefakte (Stufe 4), Fähigkeit ask: kurze, gedächtnislose Antworten über die Harness des Betrachters.
// Ohne Werkzeuge, ohne MCP, ohne gespeicherte Sitzung (Adapter.sample, bisher nur Claude Code), mit Zustimmung je
// Person, Grenzen je Seite und Abbruch. Läuft immer auf diesem Mac, egal wo das Projekt sonst arbeitet.
import type { AskMessage, RuntimePush } from '@shared/api/runtime'
import type { HarnessId } from '@shared/types'
import { getRepo } from '../context'
import { cachedHarness, getAdapter } from '../harness/registry'
import type { HarnessRun } from '../harness/types'
import { harnessPolicyBlock } from '../sync/harness-policy'

export const ASK_LIMITS = {
  /** Eingabe gesamt (Nachrichten + Systemanweisung), Zeichen */
  inputChars: 32_000,
  /** Antwort: danach wird abgebrochen und truncated gemeldet */
  outputChars: 32_000,
  perMinute: 6,
  perDay: 60,
  /** alle Seiten zusammen auf diesem Gerät */
  devicePerDay: 200,
  timeoutMs: 120_000,
  messages: 40
}

/** Harnesses, die kurze Antworten garantiert ohne Werkzeuge geben können (Reihenfolge = Vorrang) */
const ASK_HARNESSES: HarnessId[] = ['claude-code']

const BASE_SYSTEM = [
  'Du beantwortest eine Anfrage einer Webseite (Live-Artefakt) für die Person, die sie gerade ansieht.',
  'Du hast keine Werkzeuge, keinen Dateizugriff und kein Gedächtnis: Alles Nötige steht in der Anfrage.',
  'Antworte nur mit dem verlangten Inhalt, ohne Vorrede. Verlangt die Seite JSON, antworte nur mit gültigem JSON.'
].join(' ')

export function askAvailability(projectId: string): { harness: HarnessId | null; reason: string | null } {
  for (const id of ASK_HARNESSES) {
    if (!getAdapter(id).sample) continue
    const info = cachedHarness(id)
    if (info && (!info.installed || info.loggedIn === false)) continue
    if (harnessPolicyBlock(getRepo(), projectId, id)) return { harness: null, reason: 'Die Organisation erlaubt diese Harness in diesem Projekt nicht' }
    return { harness: id, reason: null }
  }
  return { harness: null, reason: 'Kurze Antworten brauchen Claude Code auf diesem Mac (installiert und angemeldet)' }
}

interface Running {
  run: HarnessRun | null
  cancelled: boolean
}

const running = new Map<string, Running>()
/** Zeitpunkte der Läufe der letzten 24 h je Seite – in den Einstellungen, damit ein Neustart die Grenze nicht aufhebt */
const HISTORY_KEY = 'runtime.askHistory'

function readHistory(): Record<string, number[]> {
  const v = getRepo().getSetting<Record<string, number[]>>(HISTORY_KEY, {})
  return v && typeof v === 'object' ? v : {}
}

export function resetAskLimits(): void {
  getRepo().setSetting(HISTORY_KEY, {})
}

/** Prüft die Grenzen je Seite und Gerät und zählt den Lauf; Fehlertext oder null */
function takeSlot(artifactId: string, now: number): string | null {
  const all: Record<string, number[]> = {}
  for (const [k, list] of Object.entries(readHistory())) {
    const kept = (Array.isArray(list) ? list : []).filter((t) => typeof t === 'number' && now - t < 86_400_000 && t <= now + 60_000)
    if (kept.length) all[k] = kept
  }
  const day = all[artifactId] ?? []
  if (Object.values(all).reduce((n, l) => n + l.length, 0) >= ASK_LIMITS.devicePerDay) return `Höchstens ${ASK_LIMITS.devicePerDay} Antworten pro Tag für alle Live-Seiten`
  if (day.length >= ASK_LIMITS.perDay) return `Höchstens ${ASK_LIMITS.perDay} Antworten pro Tag für diese Seite`
  if (day.filter((t) => now - t < 60_000).length >= ASK_LIMITS.perMinute) return `Höchstens ${ASK_LIMITS.perMinute} Antworten pro Minute`
  all[artifactId] = [...day, now]
  getRepo().setSetting(HISTORY_KEY, all)
  return null
}

export type AskOutcome = { ok: true; text: string; truncated: boolean } | { ok: false; code: 'rate_limited' | 'too_large' | 'invalid_request' | 'not_granted' | 'cancelled' | 'timeout' | 'unavailable'; message: string; text?: string }

/** Nachrichten → ein Auftrag (die CLI bekommt einen Text); letzte Nachricht muss vom Nutzer sein */
export function askPrompt(messages: AskMessage[]): string {
  if (messages.length === 1) return messages[0].content
  const before = messages
    .slice(0, -1)
    .map((m) => `[${m.role === 'user' ? 'Nutzer' : 'Antwort'}]\n${m.content}`)
    .join('\n\n')
  return `Bisheriger Verlauf:\n\n${before}\n\nNeue Nachricht des Nutzers:\n\n${messages[messages.length - 1].content}`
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
 * Ein Lauf. key = Instanz + askId (für den Abbruch); push meldet Zwischenstände (text = ganze Antwort bisher).
 * Die Zustimmung prüft der Vermittler vorher.
 */
export async function runAsk(
  o: { artifactId: string; projectId: string; key: string; askId: string; messages: AskMessage[]; system?: string; now: number },
  push: (p: RuntimePush) => void
): Promise<AskOutcome> {
  const avail = askAvailability(o.projectId)
  if (!avail.harness) return { ok: false, code: 'not_granted', message: avail.reason ?? 'Nicht verfügbar' }
  const size = o.messages.reduce((n, m) => n + m.content.length, 0) + (o.system?.length ?? 0)
  if (size > ASK_LIMITS.inputChars) return { ok: false, code: 'too_large', message: `Anfrage zu groß (höchstens ${ASK_LIMITS.inputChars} Zeichen)` }
  // eine Antwort je Seite zugleich
  for (const k of running.keys()) if (k.startsWith(`${o.artifactId}\n`)) return { ok: false, code: 'rate_limited', message: 'Es läuft schon eine Antwort für diese Seite' }
  const slot = takeSlot(o.artifactId, o.now)
  if (slot) return { ok: false, code: 'rate_limited', message: slot }
  const key = `${o.artifactId}\n${o.key}`
  const state: Running = { run: null, cancelled: false }
  running.set(key, state)
  const system = o.system?.trim() ? `${BASE_SYSTEM}\n\nAnweisung der Seite:\n${o.system.trim()}` : BASE_SYSTEM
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
    const run = adapter.sample!({ prompt: askPrompt(o.messages), system })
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
        if (ev.isError) failure = ev.text || 'Die Harness hat mit einem Fehler geantwortet'
        else if (!truncated && ev.text) text = ev.text.slice(0, ASK_LIMITS.outputChars)
      } else if (ev.type === 'error' || ev.type === 'limit') failure = ev.message
    }
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e)
  } finally {
    clearTimeout(timer)
    running.delete(key)
  }
  if (state.cancelled) return { ok: false, code: 'cancelled', message: 'Abgebrochen', ...(text ? { text } : {}) }
  if (timedOut) return { ok: false, code: 'timeout', message: 'Keine Antwort in 120 Sekunden', ...(text ? { text } : {}) }
  if (truncated) return { ok: true, text, truncated: true }
  if (failure) return { ok: false, code: 'unavailable', message: failure.slice(0, 300), ...(text ? { text } : {}) }
  return { ok: true, text, truncated: false }
}

/** Abbruch durch die Seite (signal) oder weil die Seite zugeht */
export function cancelAsk(artifactId: string, key: string): boolean {
  const r = running.get(`${artifactId}\n${key}`)
  if (!r) return false
  r.cancelled = true
  void r.run?.stop()
  return true
}

/** Alle Läufe einer Seiten-Instanz abbrechen */
export function cancelAsksOf(instance: string): void {
  for (const [k, r] of running) {
    if (k.split('\n')[1]?.startsWith(`${instance}:`)) {
      r.cancelled = true
      void r.run?.stop()
    }
  }
}
