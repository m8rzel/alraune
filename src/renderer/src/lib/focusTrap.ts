// Tab trap for dialogs: Tab and Shift+Tab stay in the topmost dialog. Pure logic (no DOM) so it is testable.

/** Selector for everything that should be reachable via Tab in the dialog */
export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

/**
 * Where Tab should jump. count: number of reachable elements in the dialog; index: position of focus among them
 * (-1 = focus is on the dialog itself or outside). Result: new index or null = the browser handles it itself.
 */
export function trapTarget(count: number, index: number, shift: boolean): number | 'none' | null {
  if (count === 0) return 'none'
  if (index < 0) return shift ? count - 1 : 0
  if (shift && index === 0) return count - 1
  if (!shift && index === count - 1) return 0
  return null
}

/**
 * Does Escape close this dialog? Only the topmost one (e.g. a confirmation above the settings), never a dialog beneath
 * an open confirmation (data-confirm on the dialog itself) or beneath a foreign select list/popover.
 */
export function escapeCloses(o: { isTopmost: boolean; confirmOpen: boolean; selfIsConfirm: boolean; foreignPopover: boolean }): boolean {
  if (o.confirmOpen && !o.selfIsConfirm) return false
  if (o.foreignPopover) return false
  return o.isTopmost
}
