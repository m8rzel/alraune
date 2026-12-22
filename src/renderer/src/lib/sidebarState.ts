// Sidebar state: collapsed remembered, and when the slid-out overlay has to stay.

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>

export const SIDEBAR_COLLAPSED_KEY = 'leitstand.sidebar'

export function readSidebarCollapsed(store: KeyValueStore): boolean {
  return store.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
}

export function writeSidebarCollapsed(store: KeyValueStore, collapsed: boolean): void {
  store.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0')
}

/** Overlay stays while a menu from it is open, focus is inside it or something is being dragged in it. */
export function peekBusy(s: { popoverOpen: boolean; focusInside: boolean; pointerHeld: boolean }): boolean {
  return s.popoverOpen || s.focusInside || s.pointerHeld
}
