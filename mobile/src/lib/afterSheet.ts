// iOS zeigt nur ein Modal zur Zeit: Nach dem Schließen eines Sheets kurz warten, bevor das nächste Sheet, die Kamera
// oder eine Dateiauswahl aufgeht – sonst bleibt der zweite Aufruf stumm hängen.
export const SHEET_CLOSE_MS = 450

export function afterSheet(fn: () => void): void {
  setTimeout(fn, SHEET_CLOSE_MS)
}
