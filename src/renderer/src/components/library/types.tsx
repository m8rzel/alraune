// Bibliothek: Farbe und Symbol je inhaltlicher Art (wie die Kacheln „Etwas Neues erstellen“ bei claude.ai).
import { PRODUCT_NAME } from '@shared/brand'
import type { ComponentType, ReactNode } from 'react'
import { ChartColumn, File, FileText, Globe, Image as ImageIcon, Palette, Plus, Presentation, Shapes, Sheet, type LucideProps } from 'lucide-react'
import type { LibraryType } from '../../lib/library'
import { cx } from '../../lib/format'
import { createKindSlots } from '../../lib/create-kinds'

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
  other: { color: '#76767E', icon: File }
}

/** Kacheln „Etwas Neues erstellen“: Art, Farbe, Symbol und Entwurf für die Startseite. */
export interface CreateTile {
  id: 'document' | 'slides' | 'table' | 'design' | 'data' | 'whiteboard' | 'custom'
  label: string
  color: string
  icon: ComponentType<LucideProps>
  beta?: boolean
  /** Anweisung an die Harness; leer = keine Pille (freier Entwurf). */
  instruction: string
  /** Kurz und ohne Werkzeugnamen: was die Pille bewirkt (Hover-Karte). */
  hint: string
  /** Platzhalter im Eingabefeld, solange die Pille steht. */
  placeholder: string
}

export const CREATE_TILES: CreateTile[] = [
  {
    id: 'document',
    label: 'Dokumente',
    color: TYPE_STYLE.document.color,
    icon: FileText,
    instruction: 'Erstelle ein Dokument (Markdown) zu dem Thema in der Nachricht.',
    hint: 'Schreibt ein Dokument als Markdown, das du in der Bibliothek öffnen und weiter bearbeiten kannst.',
    placeholder: 'Worüber soll das Dokument sein?'
  },
  {
    id: 'slides',
    label: 'Folien',
    color: TYPE_STYLE.slides.color,
    icon: Presentation,
    instruction: 'Erstelle eine Folien-Präsentation als Design mit design_create mit mode „slides“ (ein Board je Folie, 1920 × 1080, einheitlicher Stil) zu dem Thema in der Nachricht.',
    hint: 'Baut eine Präsentation: eine Folie je Board im Format 16:9, alle im selben Stil.',
    placeholder: 'Worum geht es in der Präsentation?'
  },
  {
    id: 'table',
    label: 'Tabelle',
    color: TYPE_STYLE.table.color,
    icon: Sheet,
    instruction: 'Erstelle eine Tabelle (CSV und als HTML-Ansicht) zu dem Thema in der Nachricht.',
    hint: 'Legt eine Tabelle an: als CSV-Datei und als Ansicht zum Durchsehen.',
    placeholder: 'Was soll in die Tabelle?'
  },
  {
    id: 'design',
    label: 'Design',
    color: TYPE_STYLE.design.color,
    icon: Palette,
    instruction: `Entwirf ein Oberflächen-Design mit mehreren Seiten mit design_create (ein Board je Seite, z. B. Startseite, Login, Unterseiten; Gruppen für Themenbereiche) für das, was in der Nachricht steht. Zoomen, Verschieben und Abspielen stellt ${PRODUCT_NAME} – keine eigene Leinwand-Bedienung in den Boards.`,
    hint: 'Entwirft eine Oberfläche auf einer Leinwand: ein Board je Seite, z. B. Start, Login und Unterseiten, gruppiert nach Bereichen.',
    placeholder: 'Was soll entworfen werden?'
  },
  {
    id: 'data',
    label: 'Daten',
    color: TYPE_STYLE.data.color,
    icon: ChartColumn,
    instruction: 'Werte die Daten aus der Nachricht (oder den Anhängen) aus und erstelle ein Dashboard als HTML-Seite.',
    hint: 'Wertet Daten aus und baut daraus ein Dashboard mit Diagrammen.',
    placeholder: 'Welche Daten sollen ausgewertet werden?'
  },
  {
    id: 'whiteboard',
    label: 'Whiteboard',
    color: '#A23B5E',
    icon: Shapes,
    beta: true,
    instruction:
      `Lege mit whiteboard_create ein Whiteboard zu dem Thema in der Nachricht an: Bereiche mit Überschrift für die Themen, darin Notizzettel (Farben für Kategorien), Verbinder mit Beschriftung für Zusammenhänge; Lage weglassen, ${PRODUCT_NAME} ordnet an. Kein HTML und keine eigene Zoom-, Such- oder Werkzeugleiste – Zoomen, Suchen und Bearbeiten stellt ${PRODUCT_NAME}.`,
    hint: 'Legt ein Whiteboard auf der Leinwand an: Notizzettel, Bereiche und Verbinder, die du selbst verschieben und bearbeiten kannst.',
    placeholder: 'Was soll aufs Whiteboard?'
  },
  { id: 'custom', label: 'Eigenes erstellen', color: '#6E6E76', icon: Plus, instruction: '', hint: '', placeholder: '' }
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

/**
 * Menüeinträge „Etwas Neues erstellen“ – dieselben Arten, Farben und Symbole wie die Kachelreihe (CREATE_TILES), die Pillen
 * im Eingabefeld und die Schrägstrich-Liste. „Eigenes erstellen“ steht nach einer Trennlinie am Ende.
 */
export function createTileEntries(onPick: (tile: CreateTile) => void): CreateTileEntry[] {
  const item = (t: CreateTile): CreateTileEntry => ({
    id: `create-${t.id}`,
    label: t.label,
    icon: <TypeSwatch color={t.color} icon={t.icon} size={22} />,
    hint: t.beta ? <span className="rounded-[5px] bg-raised2 px-1.5 py-px text-[10px] font-semibold tracking-wide text-muted">Beta</span> : undefined,
    onSelect: () => onPick(t)
  })
  return createKindSlots(CREATE_TILES).map((x) => (x.kind === 'separator' ? x : item(x.tile)))
}
/** Struktur wie MenuEntry (components/Menu), ohne die Abhängigkeit hierher zu ziehen. */
export type CreateTileEntry = { kind: 'separator' } | { id: string; label: string; icon: ReactNode; hint?: ReactNode; onSelect: () => void }
