// Bibliothek: Farbe und Symbol je inhaltlicher Art (wie die Kacheln „Etwas Neues erstellen“ bei claude.ai).
import type { ComponentType } from 'react'
import { ChartColumn, File, FileText, Globe, Image as ImageIcon, Palette, Plus, Presentation, Shapes, Sheet, type LucideProps } from 'lucide-react'
import type { LibraryType } from '../../lib/library'
import { cx } from '../../lib/format'

export interface TypeStyle {
  /** Kräftige Grundfarbe (Kachel, Symbol in Listen). */
  color: string
  icon: ComponentType<LucideProps>
}

export const TYPE_STYLE: Record<LibraryType, TypeStyle> = {
  document: { color: '#3E6FD9', icon: FileText },
  slides: { color: '#B8642E', icon: Presentation },
  table: { color: '#2E8A57', icon: Sheet },
  design: { color: '#7E5AD8', icon: Palette },
  data: { color: '#D0473B', icon: ChartColumn },
  image: { color: '#1F8A8A', icon: ImageIcon },
  link: { color: '#5D6B82', icon: Globe },
  other: { color: '#76746E', icon: File }
}

/** Kacheln „Etwas Neues erstellen“: Art, Farbe, Symbol und Entwurf für die Startseite. */
export interface CreateTile {
  id: 'document' | 'slides' | 'table' | 'design' | 'data' | 'whiteboard' | 'custom'
  label: string
  color: string
  icon: ComponentType<LucideProps>
  beta?: boolean
  prompt: string
}

export const CREATE_TILES: CreateTile[] = [
  { id: 'document', label: 'Dokumente', color: TYPE_STYLE.document.color, icon: FileText, prompt: 'Erstelle ein Dokument (Markdown) zu folgendem Thema: ' },
  { id: 'slides', label: 'Folien', color: TYPE_STYLE.slides.color, icon: Presentation, prompt: 'Erstelle eine Folien-Präsentation als Design mit design_create mit mode „slides“ (ein Board je Folie, 1920 × 1080, einheitlicher Stil) zu: ' },
  { id: 'table', label: 'Tabelle', color: TYPE_STYLE.table.color, icon: Sheet, prompt: 'Erstelle eine Tabelle (CSV und als HTML-Ansicht) zu: ' },
  { id: 'design', label: 'Design', color: TYPE_STYLE.design.color, icon: Palette, prompt: 'Entwirf ein Oberflächen-Design mit mehreren Seiten mit design_create (ein Board je Seite, z. B. Startseite, Login, Unterseiten; Gruppen für Themenbereiche) für: ' },
  { id: 'data', label: 'Daten', color: TYPE_STYLE.data.color, icon: ChartColumn, prompt: 'Werte folgende Daten aus und erstelle ein Dashboard als HTML-Seite: ' },
  { id: 'whiteboard', label: 'Whiteboard', color: '#A23B5E', icon: Shapes, beta: true, prompt: 'Erstelle ein Whiteboard als HTML-Seite (verschiebbare Karten, Pfeile zwischen Karten) zu: ' },
  { id: 'custom', label: 'Eigenes erstellen', color: '#6E6C66', icon: Plus, prompt: '' }
]

/** Kleines Typ-Symbol in Typfarbe (Listen, Seitenleiste, Menüs). */
export function TypeIcon({ type, size = 15, className }: { type: LibraryType; size?: number; className?: string }) {
  // Unbekannter Typ (z. B. Pin aus einer neueren Version, per Gerätewechsel gekommen): neutral statt Absturz
  const t = TYPE_STYLE[type] ?? TYPE_STYLE.other
  const Icon = t.icon
  return <Icon size={size} strokeWidth={1.9} className={cx('flex-none', className)} style={{ color: t.color }} aria-hidden />
}

/** Gefülltes Quadrat mit weißem Symbol (Neu-Menü). */
export function TypeSwatch({ color, icon: Icon, size = 20 }: { color: string; icon: ComponentType<LucideProps>; size?: number }) {
  return (
    <span className="flex flex-none items-center justify-center rounded-[5px] text-white" style={{ width: size, height: size, background: color }} aria-hidden>
      <Icon size={Math.round(size * 0.62)} strokeWidth={2} />
    </span>
  )
}
