// Texts of the model page. The page also runs outside the app (share links, iPhone), so it brings both languages itself.
const DE: Record<string, string> = {
  Drawing: 'Zeichnung',
  View: 'Ansicht',
  Iso: 'Schräg',
  Front: 'Vorne',
  Back: 'Hinten',
  Left: 'Links',
  Right: 'Rechts',
  Top: 'Oben',
  Bottom: 'Unten',
  Section: 'Schnitt',
  Measure: 'Messen',
  Edges: 'Kanten',
  Parts: 'Teile',
  Fit: 'Einpassen',
  'Flip side': 'Seite wechseln',
  'Section position': 'Lage des Schnitts',
  'Click two points. Holes snap to their center.': 'Zwei Punkte anklicken. Bohrungen rasten in der Mitte ein.',
  'Now the second point.': 'Jetzt den zweiten Punkt.',
  Distance: 'Abstand',
  'Between the faces': 'Zwischen den Flächen',
  'Between the axes': 'Zwischen den Achsen',
  Circle: 'Kreis',
  Corner: 'Ecke',
  Edge: 'Kante',
  Face: 'Fläche',
  Show: 'Einblenden',
  Hide: 'Ausblenden',
  Close: 'Schließen',
  'Try it': 'Ausprobieren',
  Pull: 'Ziehen',
  Pause: 'Pause',
  Continue: 'Weiter',
  Restart: 'Neu starten',
  Sound: 'Ton',
  'Reset view': 'Ansicht zurücksetzen',
  'Preparing the scene …': 'Szene wird vorbereitet …',
  'There is no drawing for this model.': 'Für dieses Modell gibt es keine Zeichnung.',
  'This device cannot show the 3D view (no WebGL).': 'Dieses Gerät kann die 3D-Ansicht nicht zeigen (kein WebGL).'
}

export function viewerLanguage(hash: string, browser: string): 'de' | 'en' {
  const m = /[#&]lang=(\w\w)/.exec(hash)
  return (m ? m[1] : browser.slice(0, 2)).toLowerCase() === 'de' ? 'de' : 'en'
}

export const translator = (lang: 'de' | 'en') => (s: string): string => (lang === 'de' ? (DE[s] ?? s) : s)
export const viewerStrings = (): string[] => Object.keys(DE)
