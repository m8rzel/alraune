// Library: color and icon per content kind (like the "Create something new" tiles on claude.ai).
import { PRODUCT_NAME } from '@shared/brand'
import type { ComponentType, ReactNode } from 'react'
import { Box, ChartColumn, File, FileText, Globe, Image as ImageIcon, Palette, Plus, Presentation, Shapes, Sheet, type LucideProps } from 'lucide-react'
import type { LibraryType } from '../../lib/library'
import { cx } from '../../lib/format'
import { createKindSlots } from '../../lib/create-kinds'
import { t } from '@shared/i18n'

export interface TypeStyle {
  /** Strong base color (tile, icon in lists). */
  color: string
  icon: ComponentType<LucideProps>
}

export const TYPE_STYLE: Record<LibraryType, TypeStyle> = {
  document: { color: '#3E6FD9', icon: FileText },
  slides: { color: '#B8642E', icon: Presentation },
  table: { color: '#2E8A57', icon: Sheet },
  design: { color: '#7E5AD8', icon: Palette },
  model: { color: '#C2571A', icon: Box },
  data: { color: '#D0473B', icon: ChartColumn },
  image: { color: '#1F8A8A', icon: ImageIcon },
  link: { color: '#5D6B82', icon: Globe },
  other: { color: '#76767E', icon: File }
}

/** "Create something new" tiles: kind, color, icon and draft for the home page. */
export interface CreateTile {
  id: 'document' | 'slides' | 'table' | 'design' | 'data' | 'whiteboard' | 'model' | 'custom'
  label: string
  color: string
  icon: ComponentType<LucideProps>
  beta?: boolean
  /** Instruction to the harness; empty = no pill (free draft). */
  instruction: string
  /** Short and without tool names: what the pill does (hover card). */
  hint: string
  /** Placeholder in the input field while the pill is there. */
  placeholder: string
}

// English source; label, hint and placeholder are translated on every read (getters). instruction goes to the
// harness and stays English.
const TILE_TABLE: CreateTile[] = [
  {
    id: 'document',
    label: 'Documents',
    color: TYPE_STYLE.document.color,
    icon: FileText,
    instruction: 'Create a document (Markdown) on the topic in the message.',
    hint: 'Writes a document in Markdown that you can open in the library and keep editing.',
    placeholder: 'What should the document be about?'
  },
  {
    id: 'slides',
    label: 'Slides',
    color: TYPE_STYLE.slides.color,
    icon: Presentation,
    instruction: 'Create a slide presentation as a design with design_create with mode "slides" (one board per slide, 1920 × 1080, consistent style) on the topic in the message.',
    hint: 'Builds a presentation: one slide per board in 16:9, all in the same style.',
    placeholder: 'What is the presentation about?'
  },
  {
    id: 'table',
    label: 'Table',
    color: TYPE_STYLE.table.color,
    icon: Sheet,
    instruction: 'Create a table (CSV and as an HTML view) on the topic in the message.',
    hint: 'Creates a table: as a CSV file and as a view to look through.',
    placeholder: 'What should go in the table?'
  },
  {
    id: 'design',
    label: 'Design',
    color: TYPE_STYLE.design.color,
    icon: Palette,
    instruction: `Design a multi-page user interface with design_create (one board per page, e.g. home page, login, subpages; groups for topic areas) for what the message describes. ${PRODUCT_NAME} provides zooming, panning and playback – no canvas controls of your own in the boards.`,
    hint: 'Designs an interface on a canvas: one board per page, e.g. home, login and subpages, grouped by area.',
    placeholder: 'What should be designed?'
  },
  {
    id: 'data',
    label: 'Data',
    color: TYPE_STYLE.data.color,
    icon: ChartColumn,
    instruction: 'Analyze the data from the message (or the attachments) and create a dashboard as an HTML page.',
    hint: 'Analyzes data and builds a dashboard with charts from it.',
    placeholder: 'Which data should be analyzed?'
  },
  {
    id: 'whiteboard',
    label: 'Whiteboard',
    color: '#A23B5E',
    icon: Shapes,
    beta: true,
    instruction:
      `Create a whiteboard with whiteboard_create on the topic in the message: areas with headings for the topics, sticky notes inside them (colors for categories), labeled connectors for relationships; leave out positions, ${PRODUCT_NAME} arranges them. No HTML and no zoom, search or toolbar of your own – ${PRODUCT_NAME} provides zooming, searching and editing.`,
    hint: 'Creates a whiteboard on the canvas: sticky notes, areas and connectors that you can move and edit yourself.',
    placeholder: 'What should go on the whiteboard?'
  },
  {
    id: 'model',
    label: '3D model',
    color: TYPE_STYLE.model.color,
    icon: Box,
    beta: true,
    instruction:
      'Build a 3D model of the part described in the message with the model tools: read model_guide, look at drafts with model_check, then create it with model_create. State which dimensions you assumed.',
    hint: 'Constructs a part from your description: turn, section and measure it, with a drawing and files for CAD and 3D printing.',
    placeholder: 'Which part should be constructed? Dimensions help.'
  },
  { id: 'custom', label: 'Create your own', color: '#6E6E76', icon: Plus, instruction: '', hint: '', placeholder: '' }
]

export const CREATE_TILES: CreateTile[] = TILE_TABLE.map((tile) => ({
  ...tile,
  get label() {
    return t(tile.label)
  },
  get hint() {
    return tile.hint && t(tile.hint)
  },
  get placeholder() {
    return tile.placeholder && t(tile.placeholder)
  }
}))

/** Small type icon in the type color (lists, sidebar, menus). */
export function TypeIcon({ type, size = 15, className }: { type: LibraryType; size?: number; className?: string }) {
  // Unknown type (e.g. a pin from a newer version, arrived via device switch): neutral instead of a crash
  const style = TYPE_STYLE[type] ?? TYPE_STYLE.other
  const Icon = style.icon
  return <Icon size={size} strokeWidth={1.9} className={cx('flex-none', className)} style={{ color: style.color }} aria-hidden />
}

/** Filled square with a white icon (New menu). */
export function TypeSwatch({ color, icon: Icon, size = 20 }: { color: string; icon: ComponentType<LucideProps>; size?: number }) {
  return (
    <span className="flex flex-none items-center justify-center rounded-[5px] text-white" style={{ width: size, height: size, background: color }} aria-hidden>
      <Icon size={Math.round(size * 0.62)} strokeWidth={2} />
    </span>
  )
}

/**
 * Menu entries "Create something new" – the same kinds, colors and icons as the tile row (CREATE_TILES), the pills
 * in the input field and the slash list. "Create your own" comes after a divider at the end.
 */
export function createTileEntries(onPick: (tile: CreateTile) => void): CreateTileEntry[] {
  const item = (tile: CreateTile): CreateTileEntry => ({
    id: `create-${tile.id}`,
    label: tile.label,
    icon: <TypeSwatch color={tile.color} icon={tile.icon} size={22} />,
    hint: tile.beta ? <span className="rounded-[5px] bg-raised2 px-1.5 py-px text-[10px] font-semibold tracking-wide text-muted">Beta</span> : undefined,
    onSelect: () => onPick(tile)
  })
  return createKindSlots(CREATE_TILES).map((x) => (x.kind === 'separator' ? x : item(x.tile)))
}
/** Structure like MenuEntry (components/Menu), without pulling the dependency in here. */
export type CreateTileEntry = { kind: 'separator' } | { id: string; label: string; icon: ReactNode; hint?: ReactNode; onSelect: () => void }
