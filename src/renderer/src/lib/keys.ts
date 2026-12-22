// Keyboard in views: when a key doesn't belong to the view (renderer only, needs the DOM)
/** true if a key currently belongs elsewhere: input field, editable text, open menu or dialog. */
export function keyBelongsElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return true
  const t = e.target as HTMLElement | null
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('.xterm'))) return true
  return overlayOpen()
}

/** Open menu, dialog or list: that's where the arrow keys belong. */
export const overlayOpen = (): boolean => !!document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], [aria-expanded="true"][aria-haspopup="listbox"]')
