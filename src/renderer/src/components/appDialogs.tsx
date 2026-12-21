// Dialoge rund um Projekte und App: Umbenennen, Löschen, Neu anordnen, Symbol und Farbe, Geräte,
// Tastaturkürzel, Über-Dialog, Feedback (lokale Notiz, kein Versand).
import { useEffect, useState } from 'react'
import { localeTag, t } from '@shared/i18n'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { Project } from '@shared/types'
import { act, run } from '../lib/api'
import { cx, PROJECT_COLORS } from '../lib/format'
import { PREF, usePref } from '../lib/prefs'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { PROJECT_SYMBOLS } from './project-symbols'
import { ShortcutList } from './ShortcutList'
import { Button, Field, inputCls, Modal, ProjectIcon, textareaCls } from './ui'
import { BrandLockup } from './BrandMark'
import { PRODUCT_NAME } from '@shared/brand'

function useProject(id: string): Project | undefined {
  return useStore().projects.find((p) => p.id === id)
}

export function RenameProjectDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [name, setName] = useState(p?.name ?? '')
  if (!p) return null
  const save = async () => {
    if (!name.trim() || name.trim() === p.name) return onClose()
    if (await act('projects.update', p.id, { name: name.trim() })) {
      s.reloadProjects()
      onClose()
    }
  }
  return (
    <Modal
      title={t('Rename project')}
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <form
        className="pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input aria-label={t('Project name')} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
      </form>
    </Modal>
  )
}

export function DeleteProjectDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [busy, setBusy] = useState(false)
  if (!p) return null
  const del = async () => {
    setBusy(true)
    const ok = await run('projects.delete', p.id)
    setBusy(false)
    if (!ok) return
    if (s.projectId === p.id) s.go('projects')
    s.reloadProjects()
    onClose()
    toast.success(t('“{name}” deleted', { name: p.name }))
  }
  return (
    <Modal
      title={t('Delete project?')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-autofocus>
            {t('Cancel')}
          </Button>
          <Button variant="danger" disabled={busy} onClick={del}>
            {busy ? t('Deleting …') : t('Delete permanently')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 pt-1 text-[14px] leading-normal text-text2">
        <span>
          <b className="font-medium text-ink">{t('“{name}”', { name: p.name })}</b>{' '}
          {t('will be removed from {product} along with its project chat, threads, decisions, memory and routing rules. This can’t be undone.', { product: PRODUCT_NAME })}
        </span>
        <span className="text-[13px] text-muted">
          {t('The working folder')} <span className="font-mono text-[12px]">{p.path.replace(/^\/Users\/[^/]+/, '~')}</span>{' '}
          {t('stays unchanged on disk. Rather just hide it? Then use “Archive”.')}
        </span>
      </div>
    </Modal>
  )
}

export function ReorderProjectsDialog({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const [order, setOrder] = usePref<string[]>(PREF.projectOrder, [])
  const pinned = s.projects.filter((p) => p.pinned && !p.archived)
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  const [list, setList] = useState(() => [...pinned].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name)).map((p) => p.id))
  const move = (i: number, d: number) =>
    setList((l) => {
      const n = [...l]
      const j = i + d
      if (j < 0 || j >= n.length) return l
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })
  return (
    <Modal
      title={t('Arrange pinned projects')}
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setOrder(list)
              onClose()
            }}
          >
            {t('Done', undefined, 'finished')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1 pt-1">
        {list.length === 0 && <span className="text-[13px] text-muted">{t('No pinned projects.')}</span>}
        {list.map((id, i) => {
          const p = s.projects.find((x) => x.id === id)
          if (!p) return null
          return (
            <div key={id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover">
              <ProjectIcon id={p.id} name={p.name} color={p.color} size={20} />
              <span className="min-w-0 flex-1 truncate text-[14px]">{p.name}</span>
              <button aria-label={t('Move {name} up', { name: p.name })} disabled={i === 0} onClick={() => move(i, -1)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink disabled:opacity-30">
                <ArrowUp size={14} />
              </button>
              <button aria-label={t('Move {name} down', { name: p.name })} disabled={i === list.length - 1} onClick={() => move(i, 1)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink disabled:opacity-30">
                <ArrowDown size={14} />
              </button>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

/** Symbol- und Farbwahl (Projektkopf, Einstellungen). Farbe in der DB, Symbol lokal. */
export function SymbolColorPicker({ project, onChanged }: { project: Project; onChanged?: () => void }) {
  const s = useStore()
  const [symbols, setSymbols] = usePref<Record<string, string>>('projectSymbols', {})
  const current = symbols[project.id]
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">{t('Color')}</span>
        <div className="flex flex-wrap gap-1.5">
          {PROJECT_COLORS.map((c) => (
            <button
              key={c}
              aria-label={t('Color {color}', { color: c })}
              aria-pressed={c === project.color}
              onClick={() => void act('projects.update', project.id, { color: c }).then((r) => r && (s.reloadProjects(), onChanged?.()))}
              className={cx('flex h-7 w-7 items-center justify-center rounded-lg border-2 transition-transform hover:scale-105', c === project.color ? 'border-ink' : 'border-transparent')}
              style={{ background: `color-mix(in srgb, ${c} 22%, var(--c-bg))` }}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-muted">{t('Icon')}</span>
        <div className="grid grid-cols-7 gap-1">
          <button
            aria-label={t('Initials')}
            aria-pressed={!current}
            onClick={() => {
              const n = { ...symbols }
              delete n[project.id]
              setSymbols(n)
            }}
            className={cx('flex h-8 items-center justify-center rounded-lg text-[11px] font-semibold hover:bg-hover', !current && 'bg-active')}
          >
            Aa
          </button>
          {Object.entries(PROJECT_SYMBOLS).map(([key, Icon]) => (
            <button
              key={key}
              aria-label={t('Icon {name}', { name: key })}
              aria-pressed={current === key}
              onClick={() => setSymbols({ ...symbols, [project.id]: key })}
              className={cx('flex h-8 items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink', current === key && 'bg-active text-ink')}
            >
              <Icon size={16} />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={t('Keyboard shortcuts')} onClose={onClose} width={520}>
      <div className="pt-1">
        <ShortcutList />
      </div>
    </Modal>
  )
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const s = useStore()
  return (
    <Modal title={t('About {product}', { product: PRODUCT_NAME })} onClose={onClose} width={420}>
      <div className="flex flex-col gap-2 pt-1 pb-1 text-[14px] text-text2">
        <BrandLockup size={28} className="mb-1 text-ink" />
        <span>{t('Orchestrator for Claude Code, Codex, Gemini CLI, OpenCode and Grok Build with project chat.')}</span>
        <span className="text-[13px] text-muted">
          {t('Version {version} · {platform} · Device {device}', { version: s.info?.version ?? '–', platform: s.info?.platform ?? '', device: s.info?.deviceName ?? '–' })}
        </span>
        <span className="text-xs text-faint">{t('Harness logos: simple-icons (CC0). Trademarks belong to their respective owners.')}</span>
      </div>
    </Modal>
  )
}

/** Feedback als lokale Notiz (Doc im Projekt), vorausgefüllt mit Kontext. Es wird nichts versendet. */
export function FeedbackDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const s = useStore()
  const p = useProject(projectId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [context, setContext] = useState('')
  useEffect(() => {
    if (!p) return
    setContext(
      [
        t('- Project: {name}', { name: p.name }),
        t('- View: {view}', { view: s.threadId ? t('Thread') : s.rightTab === 'context' ? t('Context') : t('Project chat') }),
        t('- Version: {version} on {device}', { version: s.info?.version ?? '–', device: s.info?.deviceName ?? '–' }),
        t('- Time: {time}', { time: new Date().toLocaleString(localeTag()) })
      ].join('\n')
    )
  }, [p, s.threadId, s.rightTab, s.info])
  if (!p) return null
  const save = async () => {
    setBusy(true)
    const title = t('Feedback {date}', { date: new Date().toLocaleDateString(localeTag()) })
    const doc = await act('hub.docs.create', p.id, title)
    if (doc) await act('hub.docs.save', doc.id, { content: `# ${title}\n\n${text.trim() || t('(no text)')}\n\n## ${t('Context')}\n\n${context}\n` })
    setBusy(false)
    if (doc) {
      toast.withAction(t('Feedback saved as a note'), t('Open'), () => {
        s.openProject(p.id)
        s.go('docs')
      })
      onClose()
    }
  }
  return (
    <Modal
      title={t('Send feedback')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">{t('Saved only locally as a doc – nothing is sent.')}</span>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t('Save as note')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1">
        <textarea autoFocus className={cx(textareaCls, 'min-h-[120px]')} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('What did you notice? What did you expect?')} />
        <Field label={t('Context (gets attached)')}>
          <textarea className={cx(textareaCls, 'min-h-[86px] font-mono text-[12px]')} value={context} onChange={(e) => setContext(e.target.value)} />
        </Field>
      </div>
    </Modal>
  )
}
