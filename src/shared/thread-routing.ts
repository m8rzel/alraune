// Wohin hat der Koordinator eine Nachricht des Nutzers gegeben? (wie bei claude.ai: Zeile unter der Nachricht im
// Projekt-Chat). Gespeichert in meta.routedThreads der auslösenden Nutzer-Nachricht – bleibt lokal (geht nicht in den
// Abgleich, siehe sync/records META_KEYS), so wie die Thread-Karten im Projekt-Chat auch.
// Dazu: Worte des Nutzers an einer Koordinator-Nachricht im Thread (meta.userWords) und die Kurzfassung, die der
// Koordinator bekommt, wenn der Nutzer direkt in einem Thread schreibt.
import { plainTitle } from './notice-text'
import { t } from './i18n'

export type RoutedAction = 'started' | 'messaged'

export interface RoutedThread {
  threadId: string
  /** Titel zum Zeitpunkt der Weitergabe (die Oberfläche zeigt den aktuellen, wenn sie ihn kennt) */
  title: string
  action: RoutedAction
}

const MAX_ROUTED = 12

/** Gültige Einträge aus meta.routedThreads (fremde oder kaputte Werte fallen weg). */
export function routedThreadsOf(meta: Record<string, unknown> | null | undefined): RoutedThread[] {
  const raw = meta?.routedThreads
  if (!Array.isArray(raw)) return []
  const out: RoutedThread[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o.threadId !== 'string' || !o.threadId) continue
    if (o.action !== 'started' && o.action !== 'messaged') continue
    out.push({ threadId: o.threadId, title: typeof o.title === 'string' ? o.title : '', action: o.action })
  }
  return out.slice(0, MAX_ROUTED)
}

/**
 * Eintrag ergänzen: je Thread nur eine Zeile. „Gestartet“ bleibt „gestartet“, auch wenn derselbe Zug danach noch eine
 * Nachricht an den neuen Thread schickt.
 */
export function addRoutedThread(list: RoutedThread[], entry: RoutedThread): RoutedThread[] {
  const i = list.findIndex((x) => x.threadId === entry.threadId)
  if (i < 0) return [...list, entry].slice(0, MAX_ROUTED)
  const cur = list[i]
  const next = { ...cur, title: entry.title || cur.title, action: cur.action === 'started' ? 'started' : entry.action } satisfies RoutedThread
  return list.map((x, k) => (k === i ? next : x))
}

/**
 * Thread-Karten im Projekt-Chat, die schon als Zeile unter einer Nutzer-Nachricht stehen („Neuer Thread … gestartet“),
 * fallen weg – wie bei claude.ai gibt es den Verweis nur einmal. Karten ohne solche Zeile (direkt gestartet, ältere
 * Verläufe) bleiben.
 */
export function withoutRoutedThreadCards<M extends { kind: string; meta: Record<string, unknown> | null | undefined }>(messages: M[]): M[] {
  const routed = new Set<string>()
  // Nur „gestartet“: ein bloß weitergegebener Thread hat seine Karte an der Stelle, wo er begann
  for (const m of messages) for (const r of routedThreadsOf(m.meta)) if (r.action === 'started') routed.add(r.threadId)
  if (!routed.size) return messages
  return messages.filter((m) => !(m.kind === 'thread_card' && typeof m.meta?.threadId === 'string' && routed.has(m.meta.threadId)))
}

/** Text der Zeile unter der Nutzer-Nachricht. */
export function routedLabel(entry: Pick<RoutedThread, 'action' | 'title'>): string {
  const title = plainTitle(entry.title)
  return entry.action === 'started' ? t('Started new thread “{title}”', { title }) : t('Passed on to thread “{title}”', { title })
}

/** Worte des Nutzers an einer Koordinator-Nachricht im Thread (meta.userWords), sonst null. */
export function userWordsOf(meta: Record<string, unknown> | null | undefined): string | null {
  const w = meta?.userWords
  return typeof w === 'string' && w.trim() ? w : null
}

/** Worte des Nutzers für meta.userWords: getrimmt und begrenzt (sie stehen nur zur Anzeige da). */
export function cleanUserWords(words: string | null | undefined, max = 4000): string | undefined {
  const w = words?.trim()
  if (!w) return undefined
  return w.length > max ? w.slice(0, max - 1) + '…' : w
}

/** Ein Satz aus einem Text: bis zum ersten Satzende oder Zeilenumbruch, höchstens max Zeichen. */
export function firstSentence(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(\s|$)/.exec(flat)
  const s = m ? m[1] : flat
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/**
 * Hinweis an den Koordinator, wenn der Nutzer direkt in einem Thread schreibt (oder dort einen startet): wer, welcher
 * Thread, ein Satz – nie die ganze Thread-Historie.
 */
export function directThreadNote(input: { title: string; threadId: string; text: string; started?: boolean }): string {
  const what = input.started ? 'started a thread directly' : 'wrote directly in the thread'
  const sentence = firstSentence(input.text)
  return `The user ${what}: “${plainTitle(input.title)}” (${input.threadId})${sentence ? ` – ${sentence}` : ''}`
}
