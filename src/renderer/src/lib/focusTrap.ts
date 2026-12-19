// Tab-Falle für Dialoge: Tab und Umschalt+Tab bleiben im obersten Dialog. Reine Logik (ohne DOM), damit sie testbar ist.

/** Selektor für alles, was im Dialog per Tab erreichbar sein soll */
export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

/**
 * Wohin Tab springen soll. count: Zahl der erreichbaren Elemente im Dialog; index: Position des Fokus darunter
 * (-1 = Fokus liegt auf dem Dialog selbst oder außerhalb). Ergebnis: neuer Index oder null = Browser macht es selbst.
 */
export function trapTarget(count: number, index: number, shift: boolean): number | 'none' | null {
  if (count === 0) return 'none'
  if (index < 0) return shift ? count - 1 : 0
  if (shift && index === 0) return count - 1
  if (!shift && index === count - 1) return 0
  return null
}

/**
 * Schließt Escape diesen Dialog? Nur den obersten (z. B. Bestätigung über den Einstellungen), nie einen Dialog unter
 * einer offenen Bestätigung (data-confirm am Dialog selbst) oder unter einer fremden Auswahlliste/einem Popover.
 */
export function escapeCloses(o: { isTopmost: boolean; confirmOpen: boolean; selfIsConfirm: boolean; foreignPopover: boolean }): boolean {
  if (o.confirmOpen && !o.selfIsConfirm) return false
  if (o.foreignPopover) return false
  return o.isTopmost
}
