// Zustand der Seitenleiste: eingeklappt gemerkt, und wann die aufgeglittene Überlagerung bleiben muss.

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

export const SIDEBAR_COLLAPSED_KEY = 'leitstand.sidebar'

export function readSidebarCollapsed(store: KeyValueStore): boolean {
  return store.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
}

export function writeSidebarCollapsed(store: KeyValueStore, collapsed: boolean): void {
  store.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0')
}

/** Überlagerung bleibt, solange ein Menü daraus offen ist, der Fokus darin liegt oder darin gezogen wird. */
export function peekBusy(s: { popoverOpen: boolean; focusInside: boolean; pointerHeld: boolean }): boolean {
  return s.popoverOpen || s.focusInside || s.pointerHeld
}
