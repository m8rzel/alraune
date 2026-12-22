// Offene Inhalte (Artefakte, Anhänge, Änderungen eines Threads) als Tabs im rechten Inhalts-Panel – je Projekt
// gemerkt (localStorage), wie bei claude.ai: Chat links schmal, Inhalt rechts groß.
import { createContext, useContext } from 'react'
import type { MessageAttachment } from '@shared/attachments'
import { getPref, setPref, usePref } from './prefs'

export type ContentTab =
  | { id: string; kind: 'artifact'; artifactId: string; title: string; /** Board eines Designs, das gezeigt werden soll (Verweis aus dem Text) */ boardId?: string; boardNonce?: number }
  | { id: string; kind: 'attachment'; path: string; title: string; attachment: MessageAttachment }
  | { id: string; kind: 'changes'; threadId: string; title: string }
  | { id: string; kind: 'simulator'; threadId: string; title: string }

/** Tab ohne id: die id ergibt sich aus dem Inhalt (derselbe Inhalt öffnet denselben Tab). */
export type ContentTabInput = ContentTab extends infer T ? (T extends ContentTab ? Omit<T, 'id'> : never) : never

export interface ContentState {
  tabs: ContentTab[]
  active: string | null
  /** Chat ausgeblendet, Inhalt füllt alles rechts der Seitenleiste. */
  expanded: boolean
  /** Panel ausgeblendet, Tabs bleiben gemerkt (wieder einblenden über den Knopf in der Kopfzeile). */
  hidden?: boolean
}

const EMPTY: ContentState = { tabs: [], active: null, expanded: false, hidden: false }
const key = (scope: string) => `contentTabs.${scope}`
/** Breite der Chat-Spalte neben offenem Inhalt (px), für alle Projekte gleich. */
export const CHAT_COLUMN_PREF = 'contentChatWidth'
export const CHAT_COLUMN_DEFAULT = 370
export const CHAT_COLUMN_MIN = 320

export function tabIdOf(t: ContentTabInput): string {
  if (t.kind === 'artifact') return `artifact:${t.artifactId}`
  if (t.kind === 'attachment') return `attachment:${t.path}`
  if (t.kind === 'simulator') return `simulator:${t.threadId}`
  return `changes:${t.threadId}`
}

export function getContent(scope: string): ContentState {
  return getPref<ContentState>(key(scope), EMPTY)
}

function update(scope: string, fn: (s: ContentState) => ContentState): void {
  setPref(key(scope), fn(getContent(scope)))
}

/** Öffnet einen Inhalt als Tab (oder wählt ihn, wenn er schon offen ist) und blendet das Panel ein. */
export function openContent(scope: string, input: ContentTabInput): void {
  const id = tabIdOf(input)
  update(scope, (s) => {
    const exists = s.tabs.some((t) => t.id === id)
    const tabs = exists ? s.tabs.map((t) => (t.id === id ? ({ ...input, id } as ContentTab) : t)) : [...s.tabs, { ...input, id } as ContentTab]
    return { ...s, tabs, active: id, hidden: false }
  })
}

export function setContentHidden(scope: string, hidden: boolean): void {
  update(scope, (s) => ({ ...s, hidden, expanded: hidden ? false : s.expanded }))
}

/** Panel sichtbar? (mindestens ein Tab und nicht ausgeblendet) */
export const contentVisible = (s: ContentState) => s.tabs.length > 0 && !s.hidden

export function closeContent(scope: string, id: string): void {
  update(scope, (s) => {
    const i = s.tabs.findIndex((t) => t.id === id)
    if (i < 0) return s
    const tabs = s.tabs.filter((t) => t.id !== id)
    // Wie im Browser: der rechte Nachbar wird aktiv, sonst der linke
    const active = s.active === id ? (tabs[i] ?? tabs[i - 1] ?? null)?.id ?? null : s.active
    return { tabs, active, expanded: tabs.length ? s.expanded : false, hidden: tabs.length ? s.hidden : false }
  })
}

export function closeAllContent(scope: string): void {
  setPref(key(scope), EMPTY)
}

export function selectContent(scope: string, id: string): void {
  update(scope, (s) => (s.tabs.some((t) => t.id === id) ? { ...s, active: id } : s))
}

export function setContentExpanded(scope: string, expanded: boolean): void {
  update(scope, (s) => ({ ...s, expanded }))
}

/** Titel eines offenen Tabs nachziehen (z. B. nach Umbenennen). */
export function retitleContent(scope: string, id: string, title: string): void {
  update(scope, (s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === id && t.title !== title ? { ...t, title } : t)) }))
}

export function moveContent(scope: string, id: string, toIndex: number): void {
  update(scope, (s) => {
    const from = s.tabs.findIndex((t) => t.id === id)
    if (from < 0) return s
    const tabs = [...s.tabs]
    const [t] = tabs.splice(from, 1)
    tabs.splice(Math.max(0, Math.min(tabs.length, toIndex)), 0, t)
    return { ...s, tabs }
  })
}

/** Bereich mit Inhalts-Panel (Projekt-Id); null = kein Panel da (z. B. Bibliothek) → Vorschau als Dialog. */
export const ContentScope = createContext<string | null>(null)

/** Öffnen im Panel, falls vorhanden; sonst false (Aufrufer zeigt den Dialog). */
export function useOpenContent(): ((input: ContentTabInput) => boolean) {
  const scope = useContext(ContentScope)
  return (input) => {
    if (!scope) return false
    openContent(scope, input)
    return true
  }
}

export function useContent(scope: string): ContentState {
  return usePref<ContentState>(key(scope), EMPTY)[0]
}
