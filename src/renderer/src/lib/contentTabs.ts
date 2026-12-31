// Open content (artifacts, attachments, a thread's changes) as tabs in the right content panel – remembered per project
// (localStorage), like claude.ai: chat narrow on the left, content large on the right.
import { createContext, useContext } from 'react'
import type { MessageAttachment } from '@shared/attachments'
import { forgetZoom } from './zoom'
import { getPref, setPref, usePref } from './prefs'

export type ContentTab =
  | { id: string; kind: 'artifact'; artifactId: string; title: string; /** Board of a design that should be shown (reference from the text) */ boardId?: string; boardNonce?: number }
  | { id: string; kind: 'attachment'; path: string; title: string; attachment: MessageAttachment }
  | { id: string; kind: 'changes'; threadId: string; title: string }
  | { id: string; kind: 'simulator'; threadId: string; title: string }

/** Tab without id: the id follows from the content (the same content opens the same tab). */
export type ContentTabInput = ContentTab extends infer T ? (T extends ContentTab ? Omit<T, 'id'> : never) : never

export interface ContentState {
  tabs: ContentTab[]
  active: string | null
  /** Chat hidden, content fills everything to the right of the sidebar. */
  expanded: boolean
  /** Panel hidden, tabs stay remembered (show again via the button in the header). */
  hidden?: boolean
}

const EMPTY: ContentState = { tabs: [], active: null, expanded: false, hidden: false }
const key = (scope: string) => `contentTabs.${scope}`
/** Width of the chat column next to open content (px), the same for all projects. */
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

/** Opens content as a tab (or selects it if it is already open) and shows the panel. */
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

/** Panel visible? (at least one tab and not hidden) */
export const contentVisible = (s: ContentState) => s.tabs.length > 0 && !s.hidden

/** ID the zoom level of a tab is kept under */
export const zoomIdOf = (t: ContentTab): string => (t.kind === 'artifact' ? t.artifactId : t.id)

/** Page or dialog of an artifact closed: its zoom goes too, unless it is still open as a tab */
export function forgetArtifactZoom(scope: string, artifactId: string): void {
  if (!getContent(scope).tabs.some((t) => t.kind === 'artifact' && t.artifactId === artifactId)) forgetZoom(artifactId)
}

export function closeContent(scope: string, id: string): void {
  const closing = getContent(scope).tabs.find((t) => t.id === id)
  if (closing) forgetZoom(zoomIdOf(closing))
  update(scope, (s) => {
    const i = s.tabs.findIndex((t) => t.id === id)
    if (i < 0) return s
    const tabs = s.tabs.filter((t) => t.id !== id)
    // Like in the browser: the right neighbor becomes active, otherwise the left one
    const active = s.active === id ? (tabs[i] ?? tabs[i - 1] ?? null)?.id ?? null : s.active
    return { tabs, active, expanded: tabs.length ? s.expanded : false, hidden: tabs.length ? s.hidden : false }
  })
}

export function closeAllContent(scope: string): void {
  for (const t of getContent(scope).tabs) forgetZoom(zoomIdOf(t))
  setPref(key(scope), EMPTY)
}

export function selectContent(scope: string, id: string): void {
  update(scope, (s) => (s.tabs.some((t) => t.id === id) ? { ...s, active: id } : s))
}

export function setContentExpanded(scope: string, expanded: boolean): void {
  update(scope, (s) => ({ ...s, expanded }))
}

/** Update the title of an open tab (e.g. after renaming). */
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

/** Area with content panel (project id); null = no panel (e.g. library) → preview as a dialog. */
export const ContentScope = createContext<string | null>(null)

/** Open in the panel if there is one; otherwise false (the caller shows the dialog). */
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
