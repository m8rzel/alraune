/**
 * Platzhalter am Anfang der Kopfzeilen: hält den Platz der Titelleiste frei (Umschalter, Zurück/Vor, Projekt), soweit sie
 * in den Inhalt hineinragt. --tb-nav-end setzt TitleBar, --tb-place-w PlaceBar, --main-left die Shell (Breite der offenen Seitenleiste bzw. 0).
 */
export function HeaderLead() {
  return <span aria-hidden data-header-lead className="flex-none" style={{ width: HEADER_LEAD_WIDTH }} />
}

// Rechte Kante der Titelzeile: Pfeile (--tb-nav-end) und, wenn ein Ortstitel steht (Breite > 0), dessen Ende (Lage wie
// PLACE_LEFT plus Breite); ohne Titel fällt der zweite Wert per (1px − min(1px, Breite)) · 100000 weit unter null
/** Linke Kante des Ortstitels (PlaceBar): bündig mit dem Inhalt, mindestens rechts neben den Pfeilen. */
export const PLACE_LEFT = 'max(calc(var(--main-left, 0px) + 12px), calc(var(--tb-nav-end, 0px) + 6px))'
const PLACE_END = `calc(${PLACE_LEFT} + var(--tb-place-w, 0px))`
const HEADER_LEAD_WIDTH = `max(0px, calc(var(--tb-nav-end, 0px) - var(--main-left, 0px)), calc(${PLACE_END} - var(--main-left, 0px) - (1px - min(1px, var(--tb-place-w, 0px))) * 100000))`
