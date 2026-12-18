/**
 * Platzhalter am Anfang der Kopfzeilen: hält den Platz der Titelleiste frei (Umschalter, Zurück/Vor, Projekt), soweit sie
 * in den Inhalt hineinragt. --tb-end setzt TitleBar, --main-left die Shell (Breite der offenen Seitenleiste bzw. 0).
 */
export function HeaderLead() {
  return <span aria-hidden data-header-lead className="flex-none" style={{ width: 'max(0px, calc(var(--tb-end, 0px) - var(--main-left, 0px)))' }} />
}
