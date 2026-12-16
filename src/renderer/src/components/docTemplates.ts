// Vorlagen für „Neu aus einer Vorlage“ (Seitenleiste › Deine Bibliothek). Landen als Doc im Projekt.
export interface DocTemplate {
  title: string
  description: string
  content: (projectName: string) => string
}

const today = () => new Date().toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })

export const DOC_TEMPLATES: DocTemplate[] = [
  {
    title: 'Projektplan',
    description: 'Ziel, Meilensteine, offene Fragen',
    content: (p) => `# Projektplan – ${p}\n\nStand: ${today()}\n\n## Ziel\n\n## Meilensteine\n\n1. \n2. \n3. \n\n## Offene Fragen\n\n- \n`
  },
  {
    title: 'Entscheidungsprotokoll',
    description: 'Kontext, Optionen, Entscheidung',
    content: (p) => `# Entscheidung – ${p}\n\nDatum: ${today()}\n\n## Kontext\n\n## Optionen\n\n- A: \n- B: \n\n## Entscheidung\n\n## Folgen\n`
  },
  {
    title: 'Release-Notizen',
    description: 'Neu, geändert, behoben',
    content: (p) => `# Release-Notizen – ${p}\n\n${today()}\n\n## Neu\n\n## Geändert\n\n## Behoben\n`
  },
  {
    title: 'Besprechungsnotiz',
    description: 'Teilnehmer, Punkte, Aufgaben',
    content: (p) => `# Besprechung – ${p}\n\n${today()}\n\n## Teilnehmer\n\n## Punkte\n\n## Aufgaben\n\n- [ ] \n`
  }
]
