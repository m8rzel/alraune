// Tastatur in Ansichten: Wann eine Taste nicht der Ansicht gehört (nur Renderer, braucht das DOM)
/** true, wenn eine Taste gerade woanders hingehört: Eingabefeld, editierbarer Text, offenes Menü oder Dialog. */
export function keyBelongsElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return true
  const t = e.target as HTMLElement | null
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('.xterm'))) return true
  return overlayOpen()
}

/** Offenes Menü, Dialog oder Liste: dort gehören die Pfeiltasten hin. */
export const overlayOpen = (): boolean => !!document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"], [aria-expanded="true"][aria-haspopup="listbox"]')
