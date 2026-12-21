// Nachrichten-Hover wie in claude.ai: Beim Darüberfahren schwebt oben rechts, halb über der oberen Kante, eine kleine
// Leiste (Zeit, Reaktion, Antworten, Kopieren, Bearbeiten, Mehr). Sie nimmt keinen Platz im Verlauf ein, nichts springt. Reaktionen stehen als Pillen
// unter der Nachricht, gespeichert an der Nachricht selbst (ziehen beim Gerätewechsel mit); Klick auf die eigene nimmt
// sie zurück, der Hinweis zeigt, von wem sie ist. Harness und Koordinator reagieren über das Werkzeug message_react.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { Check, Copy, CornerUpLeft, MessageSquarePlus, MoreHorizontal, Pencil, RotateCcw, Search, SmilePlus, Trash2 } from 'lucide-react'
import { reactionsOf } from '@shared/reactions'
import type { Message, MessageReaction } from '@shared/types'
import { friendlyError, invoke } from '../lib/api'
import { cx, relTime } from '../lib/format'
import { toast } from '../lib/toast'
import { MenuButton, Popover, type MenuEntry } from './Menu'
import { confirmDialog } from './controls'
import { MessageAuthorLine } from './MessageAuthor'

const FREQUENT = ['👍', '👎', '❤️', '😂', '🎉', '🤔', '👀', '🙏']

/** Auswahl mit Stichwörtern (deutsch/englisch) für die Suche – bewusst kurz, keine ganze Emoji-Bibliothek. */
const EMOJIS: [string, string][] = [
  ['👍', 'daumen hoch gut ok passt ja like thumbs up'],
  ['👎', 'daumen runter schlecht nein passt nicht dislike thumbs down'],
  ['❤️', 'herz liebe love heart'],
  ['😂', 'lachen lustig tränen laugh lol'],
  ['🎉', 'party feier glückwunsch tada celebrate'],
  ['🤔', 'nachdenken hmm frage think'],
  ['👀', 'augen gesehen schaue look eyes'],
  ['🙏', 'danke bitte thanks pray'],
  ['🔥', 'feuer stark super fire'],
  ['✅', 'erledigt fertig haken done check'],
  ['❌', 'nein falsch kreuz no wrong'],
  ['⚠️', 'warnung achtung warning'],
  ['💡', 'idee glühbirne idea'],
  ['🚀', 'rakete start schnell launch ship rocket'],
  ['👏', 'klatschen applaus bravo clap'],
  ['💪', 'stark kraft muskel strong'],
  ['😊', 'lächeln freundlich smile'],
  ['😅', 'puh verlegen schwitzen sweat'],
  ['😍', 'verliebt toll love eyes'],
  ['😮', 'staunen wow überrascht surprised'],
  ['😢', 'traurig weinen sad'],
  ['😡', 'wütend ärger angry'],
  ['🙈', 'peinlich affe oops'],
  ['🤯', 'umgehauen kopf explodiert mind blown'],
  ['😴', 'müde schlafen sleep'],
  ['🙌', 'hurra hände hooray'],
  ['🤝', 'einverstanden deal handschlag agree'],
  ['👌', 'ok perfekt passt fine'],
  ['✨', 'glanz neu schön sparkle'],
  ['⭐', 'stern favorit star'],
  ['💯', 'hundert perfekt voll 100'],
  ['📌', 'merken pin wichtig'],
  ['📝', 'notiz schreiben note'],
  ['🐛', 'fehler bug käfer'],
  ['🔧', 'reparieren werkzeug fix tool'],
  ['⏳', 'warten zeit dauert wait'],
  ['🎯', 'ziel treffer genau target'],
  ['🧠', 'gehirn klug denken brain'],
  ['☕', 'kaffee pause coffee'],
  ['🍀', 'glück viel glück luck']
]

/** „In neuem Thread fortsetzen“: neuer Thread mit der Antwort als Ausgangspunkt (der Router wählt die Harness). */
export async function continueInNewThread(projectId: string, content: string): Promise<{ id: string; title: string } | null> {
  const first = plainText(content).split('\n').find((l) => l.trim()) ?? t('Continuation')
  const title = first.length > 60 ? `${first.slice(0, 57).trimEnd()}…` : first
  try {
    const started = await invoke('threads.start', { projectId, title, prompt: t('Continue from here. The starting point is this answer:\n\n{content}', { content }) })
    return { id: started.id, title: started.title }
  } catch (err) {
    toast.error((err as Error).message || t('Thread couldn’t be started'))
    return null
  }
}

const react = (messageId: string, emoji: string) =>
  invoke('messages.react', messageId, emoji).catch((err: Error) => toast.error(friendlyError(err) || t('Reaction not possible')))

/** Reiner Text aus Markdown (für „Kopieren“); „Als Markdown kopieren“ nimmt den Rohtext. */
export function plainText(md: string): string {
  return md
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
}

function EmojiPicker({ anchor, onPick, onClose, ignore }: { anchor: DOMRect; onPick: (e: string) => void; onClose: () => void; ignore: React.RefObject<HTMLElement | null> }) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    // Ohne Suche stehen die häufigen schon oben – im Raster nur die übrigen
    return s ? EMOJIS.filter(([, k]) => k.includes(s)).map(([e]) => e) : EMOJIS.map(([e]) => e).filter((e) => !FREQUENT.includes(e))
  }, [q])
  return (
    <Popover anchor={{ rect: anchor }} onClose={onClose} ignoreRefs={[ignore]} placement="top-end" label={t('Choose reaction')} className="w-[272px] p-2">
      {!q && (
        <div className="mb-1.5 flex gap-0.5 border-b border-line pb-1.5">
          {FREQUENT.map((e) => (
            <button key={e} aria-label={t('Reaction {emoji}', { emoji: e })} onClick={() => onPick(e)} className="flex h-8 w-8 items-center justify-center rounded-lg text-[17px] hover:bg-hover focus-visible:bg-hover focus-visible:outline-none">
              {e}
            </button>
          ))}
        </div>
      )}
      <label className="mb-1.5 flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-[13px] text-muted focus-within:border-line3">
        <Search size={13} />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && list[0]) onPick(list[0])
          }}
          placeholder={t('Search emoji')}
          aria-label={t('Search emoji')}
          className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-faint"
        />
      </label>
      <div className="grid max-h-[168px] grid-cols-8 gap-0.5 overflow-y-auto">
        {list.map((e) => (
          <button key={e} aria-label={t('Reaction {emoji}', { emoji: e })} onClick={() => onPick(e)} className="flex h-8 w-8 items-center justify-center rounded-lg text-[17px] hover:bg-hover focus-visible:bg-hover focus-visible:outline-none">
            {e}
          </button>
        ))}
        {list.length === 0 && <span className="col-span-8 px-1 py-2 text-[12.5px] text-faint">{t('Nothing found')}</span>}
      </div>
    </Popover>
  )
}

const ICON_BTN =
  'flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-none disabled:opacity-40'

/** Pillen unter der Nachricht: je Emoji eine, mit Zahl der Absender; die eigene ist hervorgehoben. Daneben dauerhaft „+“. */
function ReactionPills({ m, align, locked, onAdd }: { m: Message; align: 'start' | 'end'; locked: boolean; onAdd: (el: HTMLElement) => void }) {
  const groups = useMemo(() => {
    const map = new Map<string, MessageReaction[]>()
    for (const r of reactionsOf(m)) map.set(r.emoji, [...(map.get(r.emoji) ?? []), r])
    return [...map.entries()]
  }, [m])
  if (!groups.length) return null
  return (
    <div className={cx('flex flex-wrap items-center gap-1', align === 'end' && 'justify-end')}>
      {groups.map(([emoji, list]) => {
        const mine = list.some((r) => r.by === 'user')
        const who = list.map((r) => (r.by === 'user' ? t('You') : r.name === 'Koordinator' /* COORDINATOR_REACTOR, stored */ ? t('Coordinator') : (r.name ?? t('Agent')))).join(', ')
        return (
          <button
            key={emoji}
            aria-pressed={mine}
            disabled={locked}
            title={locked ? who : mine ? t('{who} – click to remove your reaction', { who }) : t('{who} – click to react too', { who })}
            aria-label={t('Reaction {emoji} from {who}', { emoji, who })}
            onClick={() => void react(m.id, emoji)}
            className={cx(
              'flex h-6 items-center gap-1 rounded-full border px-2 text-[12px] transition-colors disabled:cursor-default',
              mine ? 'border-accent/40 bg-accent-soft text-ink' : 'border-line2 bg-raised text-text2 enabled:hover:border-line3'
            )}
          >
            <span>{emoji}</span>
            <span>{list.length}</span>
          </button>
        )
      })}
      {!locked && (
        <button aria-label={t('Add reaction')} title={t('Add reaction')} onClick={(e) => onAdd(e.currentTarget)} className="flex h-6 w-6 items-center justify-center rounded-full text-faint hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:outline-none">
          <SmilePlus size={13} />
        </button>
      )}
    </div>
  )
}

/** Hülle um eine Nachricht: schwebende Aktionsleiste beim Darüberfahren und Reaktionen darunter. */
export function MessageShell({
  m,
  text,
  align,
  locked = false,
  onEdit,
  onReply,
  onRetry,
  onContinue,
  markdown,
  children
}: {
  m: Message
  /** Text zum Kopieren (bei Antworten der Markdown-Rohtext). */
  text: string
  align: 'start' | 'end'
  /** Läuft auf einem anderen Gerät: nur ansehen und kopieren. */
  locked?: boolean
  onEdit?: () => void
  /** Antworten: Zitat der Nachricht ins Eingabefeld. */
  onReply?: () => void
  onRetry?: () => void
  /** „In neuem Thread fortsetzen“ – nur wo es das gibt. */
  onContinue?: () => void
  /** Antwort in Markdown: „Kopieren“ nimmt reinen Text, das Mehr-Menü bietet den Rohtext. */
  markdown?: boolean
  children: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const [editing, setEditing] = useState(false)
  // Eigene Textnachricht: Stift bearbeitet an Ort und Stelle wie bei claude.ai (nicht mehr über das Eingabefeld)
  const inlineEdit = m.role === 'user' && m.kind === 'text' && !locked && m.meta.streaming !== true && !!text.trim()
  const startEdit = inlineEdit ? () => setEditing(true) : onEdit
  const [picker, setPicker] = useState<{ rect: DOMRect; from: HTMLElement } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const pickerFrom = useRef<HTMLElement | null>(null)
  pickerFrom.current = picker?.from ?? null
  const copy = (value: string, done = true) => {
    void navigator.clipboard.writeText(value).then(
      () => {
        if (!done) return toast.success(t('Copied as Markdown'))
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      },
      () => toast.error(t('Copying not possible'))
    )
  }
  const openPicker = (el: HTMLElement) => setPicker((p) => (p ? null : { rect: el.getBoundingClientRect(), from: el }))
  const more: MenuEntry[] = [
    ...(onRetry && !locked ? [{ label: t('Try again'), icon: <RotateCcw size={14} />, onSelect: onRetry }] : []),
    ...(markdown ? [{ label: t('Copy as Markdown'), icon: <Copy size={14} />, onSelect: () => copy(text, false) }] : []),
    ...(onContinue && !locked ? [{ label: t('Continue in new thread'), icon: <MessageSquarePlus size={14} />, onSelect: onContinue }] : [])
  ]
  // Eigene Nachrichten lassen sich löschen (der Hauptprozess prüft Rolle und Sperren noch einmal)
  if (m.role === 'user' && !locked && m.meta.streaming !== true) {
    if (more.length) more.push({ kind: 'separator' })
    more.push({ label: t('Delete'), icon: <Trash2 size={14} />, danger: true, onSelect: () => void deleteMessage(m) })
  }
  // Leiste bleibt sichtbar, solange die Emoji-Auswahl oder das Menü offen ist
  const pinned = !!picker || menuOpen
  const when = relTime(m.createdAt)
  const edited = !!m.meta.edit
  if (editing)
    return (
      <div className={cx('msg-shell relative flex flex-col gap-1.5', align === 'end' ? 'items-end' : 'items-stretch')}>
        <InlineEditor
          initial={text}
          onCancel={() => setEditing(false)}
          onSave={async (next) => {
            if (next === text) return setEditing(false)
            try {
              await invoke('messages.edit', m.id, next)
              setEditing(false)
            } catch (err) {
              toast.error(friendlyError(err))
            }
          }}
        />
      </div>
    )
  return (
    <div className={cx('msg-shell group/msg relative flex flex-col gap-1.5', align === 'end' ? 'items-end' : 'items-stretch')}>
      {/* Jede Rolle: auch Agent- und Koordinator-Nachrichten anderer Personen bekommen Zeile und Warnungen (eigene zeigen nichts) */}
      <MessageAuthorLine m={m} align={align} />
      {children}
      <ReactionPills m={m} align={align} locked={locked} onAdd={openPicker} />
      <div
        role="toolbar"
        aria-label={t('Message actions')}
        className={cx(
          'absolute -top-4 right-1 z-10 flex h-7 items-center gap-px rounded-lg border border-line bg-raised px-0.5 shadow-pop transition-opacity',
          pinned ? 'opacity-100' : 'pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
        )}
      >
        {when && (
          <span className="px-1.5 text-[11.5px] text-faint" title={new Date(m.createdAt).toLocaleString('de-DE')}>
            {when}
            {edited && ' · bearbeitet'}
          </span>
        )}
        {!locked && (
          <button aria-label={t('Add reaction')} title={t('Add reaction')} aria-expanded={!!picker} onClick={(e) => openPicker(e.currentTarget)} className={ICON_BTN}>
            <SmilePlus size={14} />
          </button>
        )}
        {onReply && !locked && (
          <button aria-label={t('Reply')} title={t('Reply')} onClick={onReply} className={ICON_BTN}>
            <CornerUpLeft size={14} />
          </button>
        )}
        <button aria-label={copied ? t('Copied') : t('Copy')} title={copied ? t('Copied') : t('Copy')} onClick={() => copy(markdown ? plainText(text) : text)} className={ICON_BTN}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        {startEdit && !locked && (
          <button aria-label={t('Edit')} title={t('Edit')} onClick={startEdit} className={ICON_BTN}>
            <Pencil size={14} />
          </button>
        )}
        {more.length > 0 && (
          <MenuButton items={more} label={t('More')} placement="bottom-end" onOpenChange={setMenuOpen} className={ICON_BTN}>
            <MoreHorizontal size={14} />
          </MenuButton>
        )}
      </div>
      {picker && (
        <EmojiPicker
          anchor={picker.rect}
          ignore={pickerFrom}
          onClose={() => {
            const from = picker.from
            setPicker(null)
            from.focus()
          }}
          onPick={(e) => {
            setPicker(null)
            void react(m.id, e)
          }}
        />
      )}
    </div>
  )
}

/** Bearbeitungsfeld an Stelle der Blase: Enter speichert, Umschalt+Enter neue Zeile, Escape bricht ab. */
function InlineEditor({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (text: string) => Promise<void> }) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  // Höhe an den Inhalt anpassen (bis 50 % der Fensterhöhe, dann scrollt das Feld)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.5)}px`
  }, [value])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const save = async () => {
    if (!value.trim() || busy) return
    setBusy(true)
    await onSave(value)
    setBusy(false)
  }
  return (
    <div className="flex w-full max-w-[640px] flex-col items-end gap-2">
      <textarea
        ref={ref}
        aria-label={t('Edit message')}
        value={value}
        rows={1}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onCancel()
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void save()
          }
        }}
        className="w-full resize-none rounded-[18px] border border-accent bg-raised px-4 py-[11px] text-[15px] leading-[1.55] text-ink outline-none"
      />
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={onCancel} className="h-7 rounded-lg bg-hover px-3 text-[13px] text-ink hover:bg-active">
          {t('Cancel')}
        </button>
        <button
          type="button"
          disabled={!value.trim() || busy}
          onClick={() => void save()}
          className="h-7 rounded-lg bg-ink px-3 text-[13px] text-surface hover:opacity-90 disabled:opacity-40"
        >
          {t('Save')}
        </button>
      </div>
    </div>
  )
}

/** Eigene Nachricht nach Rückfrage löschen. */
async function deleteMessage(m: Message): Promise<void> {
  const ok = await confirmDialog(t('The message disappears from the history. Whatever the agent has already read, it still knows.'), {
    title: t('Delete message?'),
    confirmLabel: t('Delete'),
    danger: true
  })
  if (!ok) return
  try {
    await invoke('messages.delete', m.id)
  } catch (err) {
    toast.error(friendlyError(err))
  }
}

/** Zitat einer Nachricht für „Antworten“ (Markdown-Zitat, gekürzt). */
export function quoteFor(text: string): string {
  const plain = plainText(text).replace(/\s+/g, ' ').trim()
  const cut = plain.length > 200 ? `${plain.slice(0, 197).trimEnd()}…` : plain
  return `> ${cut}\n\n`
}
