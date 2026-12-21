// Pillen für Aufträge im Eingabefeld und an gesendeten Nachrichten: „Design“ aus „Etwas Neues erstellen“,
// ein Skill, ein Connector oder ein Plugin. Hover (oder Fokus) zeigt in Alltagssprache, was die Pille bewirkt; ein Klick
// öffnet ein kleines Menü (Art wechseln, entfernen). Die Anweisung selbst ist nie als Rohtext zu sehen.
import { BookOpen, Plug, Puzzle, X } from 'lucide-react'
import { useId, type ComponentType } from 'react'
import type { LucideProps } from 'lucide-react'
import type { MessageTag } from '@shared/tags'
import { cx } from '../../lib/format'
import { CREATE_TILES, TypeSwatch, type CreateTile } from '../library/types'
import { MenuButton, type MenuEntry } from '../Menu'
import { t } from '@shared/i18n'

/** Kacheln, die als Pille taugen (ohne „Eigenes erstellen“). */
export const TAG_TILES: CreateTile[] = CREATE_TILES.filter((t) => t.instruction)

export function createTag(tile: CreateTile): MessageTag {
  // Ergebnis gleich anklickbar: Die Werkzeug-Antwort liefert dafür einen Artefakt-Link
  return { kind: 'create', id: tile.id, label: tile.label, instruction: `${tile.instruction} Link the result at the start of your reply using the reference from the tool response.` }
}

export function skillTag(name: string): MessageTag {
  return { kind: 'skill', id: name, label: name, instruction: `Use the skill "${name}" for this message (read its instructions first).` }
}

/** id: name@marktplatz (eindeutig), label: Name des Plugins. */
export function pluginTag(id: string, name: string): MessageTag {
  return { kind: 'plugin', id, label: name, instruction: `Use the plugin "${name}" for this message (${id}: its skills, commands and tools).` }
}

export function connectorTag(name: string): MessageTag {
  return { kind: 'connector', id: name, label: name, instruction: `Use the tools of the connector "${name}" for this message.` }
}

interface Look {
  color: string
  icon: ComponentType<LucideProps>
  kindLabel: string
  hint: string
  placeholder?: string
}

const NEUTRAL = 'var(--c-text2)'

/** Farbe, Symbol und Erklärung einer Pille; unbekannte Arten (ältere/neuere Version) bleiben neutral. */
export function tagLook(tag: MessageTag, descriptions?: Map<string, string>): Look {
  if (tag.kind === 'create') {
    const tile = TAG_TILES.find((t) => t.id === tag.id)
    if (tile) return { color: tile.color, icon: tile.icon, kindLabel: t('Create'), hint: tile.hint, placeholder: tile.placeholder }
  }
  if (tag.kind === 'skill')
    return { color: NEUTRAL, icon: BookOpen, kindLabel: t('Skill'), hint: descriptions?.get(`skill:${tag.id}`) || t('The skill gives the harness ready-made instructions for this kind of task.') }
  if (tag.kind === 'connector')
    return { color: NEUTRAL, icon: Plug, kindLabel: t('Connector'), hint: t('The harness may use this connector’s tools for it.') }
  if (tag.kind === 'plugin')
    return { color: NEUTRAL, icon: Puzzle, kindLabel: t('Plugin'), hint: t('The harness uses what this plugin brings: skills, commands and tools.') }
  return { color: NEUTRAL, icon: BookOpen, kindLabel: t('Task'), hint: '' }
}

function Swatch({ look, size }: { look: Look; size: number }) {
  if (look.color === NEUTRAL) {
    const Icon = look.icon
    return (
      <span className="flex flex-none items-center justify-center rounded-[5px] bg-active text-text2" style={{ width: size, height: size }} aria-hidden>
        <Icon size={Math.round(size * 0.66)} strokeWidth={2} />
      </span>
    )
  }
  return <TypeSwatch color={look.color} icon={look.icon} size={size} />
}

/** Karte mit der Erklärung (Hover/Fokus über der Pille). */
function HoverCard({ tag, look, menu = true, id }: { tag: MessageTag; look: Look; menu?: boolean; id?: string }) {
  return (
    <span
      id={id}
      role="tooltip"
      className={cx(
        'pointer-events-none invisible absolute z-30',
        // Im Eingabefeld nach oben (darunter liegt die Fußzeile), an Nachrichten nach unten (oben schneidet der Verlauf ab)
        menu ? 'bottom-[calc(100%+8px)] left-0' : 'top-[calc(100%+6px)] right-0',
        ' flex w-[264px] flex-col gap-1.5 rounded-xl border border-line bg-pop p-3 text-left opacity-0 shadow-pop transition-[opacity,visibility] delay-0 duration-100 group-hover/tag:visible group-hover/tag:opacity-100 group-hover/tag:delay-300 group-focus-within/tag:visible group-focus-within/tag:opacity-100',
        // Menü offen: die Karte würde es verdecken
        'group-has-[[aria-expanded=true]]/tag:invisible group-has-[[aria-expanded=true]]/tag:opacity-0'
      )}
    >
      <span className="flex items-center gap-2">
        <Swatch look={look} size={20} />
        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{tag.label}</span>
        <span className="flex-none text-[11px] tracking-wide text-muted uppercase">{look.kindLabel}</span>
      </span>
      {look.hint && <span className="text-[13px] leading-[1.45] text-text2">{look.hint}</span>}
      {menu && <span className="text-[12px] text-faint">{t('Click for options')}</span>}
    </span>
  )
}

/** Pille im Eingabefeld: Klick öffnet das Menü, X entfernt. */
export function TagPill({
  tag,
  onRemove,
  onReplace,
  descriptions,
  size = 'md'
}: {
  tag: MessageTag
  onRemove: () => void
  onReplace: (next: MessageTag) => void
  descriptions?: Map<string, string>
  size?: 'lg' | 'md' | 'sm'
}) {
  const look = tagLook(tag, descriptions)
  const items = (): MenuEntry[] => [
    ...(tag.kind === 'create'
      ? ([
          {
            label: t('Change type'),
            submenu: TAG_TILES.map(
              (tile): MenuEntry => ({ id: `tag-${tile.id}`, label: tile.label, icon: <TypeSwatch color={tile.color} icon={tile.icon} size={18} />, checked: tile.id === tag.id, onSelect: () => onReplace(createTag(tile)) })
            )
          },
          { kind: 'separator' }
        ] as MenuEntry[])
      : []),
    { label: t('Remove'), icon: <X size={15} />, onSelect: onRemove }
  ]
  return (
    <span className="group/tag relative inline-flex max-w-full items-center">
      <span className={cx('inline-flex max-w-full items-center rounded-lg border border-line2 bg-raised text-ink', size === 'sm' ? 'h-7' : 'h-8')}>
        <MenuButton
          label={`${look.kindLabel}: ${tag.label}`}
          title=""
          items={items}
          placement="top-start"
          width={220}
          className="flex h-full min-w-0 items-center gap-1.5 rounded-l-lg pr-1 pl-1.5 text-[13px] font-medium outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
        >
          <Swatch look={look} size={size === 'sm' ? 16 : 18} />
          <span className="truncate">{tag.label}</span>
        </MenuButton>
        <button
          aria-label={t('Remove {name}', { name: tag.label })}
          title={t('Remove')}
          onClick={onRemove}
          className="flex h-full w-6 flex-none items-center justify-center rounded-r-lg text-muted outline-none hover:bg-hover hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
        >
          <X size={13} strokeWidth={2.2} />
        </button>
      </span>
      <HoverCard tag={tag} look={look} />
    </span>
  )
}

/** Kleine Pillen über einer gesendeten Nachricht (nur ansehen, Hover erklärt). */
export function MessageTags({ list }: { list: MessageTag[] }) {
  const base = useId()
  if (!list.length) return null
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {list.map((tag, i) => {
        const look = tagLook(tag)
        return (
          <span key={`${tag.kind}:${tag.id}:${i}`} tabIndex={0} aria-describedby={`${base}-${i}`} className="group/tag relative inline-flex items-center gap-1.5 rounded-lg border border-line2 bg-raised py-[3px] pr-2 pl-1 text-[12px] font-medium text-ink outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]">
            <Swatch look={look} size={16} />
            {tag.label}
            <HoverCard tag={tag} look={look} menu={false} id={`${base}-${i}`} />
          </span>
        )
      })}
    </div>
  )
}
