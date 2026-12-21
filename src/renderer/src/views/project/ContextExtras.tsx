// Kontext-Tab: angeheftete Dateien und Speicher des Projekts (mit Aufräumen verwaister Worktrees nach Rückfrage).
import { useState } from 'react'
import { FileText, Folder, HardDrive, Pin, RefreshCw, Trash2, X } from 'lucide-react'
import type { Project } from '@shared/types'
import type { WorktreeInfo } from '@shared/api/project-tools'
import { Button, Modal, Spinner } from '../../components/ui'
import { act, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Checkbox } from '../../components/controls'
import { PRODUCT_NAME } from '@shared/brand'
import { localeTag, t, tn } from '@shared/i18n'

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toLocaleString(localeTag(), { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`
}

export function PinnedFilesSection({ project }: { project: Project }) {
  const pins = useApi('projects.pins.list', [project.id])
  const list = pins.data ?? []
  const pick = async () => {
    const res = await act('projects.pins.pick', project.id)
    if (res) pins.reload()
  }
  const unpin = async (path: string) => {
    const res = await act('projects.pins.remove', project.id, path)
    if (res) pins.reload()
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="pinned-files">
      <div className="flex items-center gap-3 text-[13px] text-muted">
        <span className="flex-none whitespace-nowrap">{t('Pinned files · {count}', { count: list.length })}</span>
        <span className="ml-auto min-w-0 truncate text-xs" title={t('The coordinator and threads get the paths as context')}>
          {t('The coordinator and threads get the paths as context')}
        </span>
      </div>
      {pins.error && <span className="text-xs text-danger">{pins.error}</span>}
      <div className="flex flex-wrap gap-1.5">
        {list.map((p) => (
          <span
            key={p.path}
            title={p.ok ? p.path : `${p.path} – ${p.problem}`}
            className={cx('group flex items-center gap-1.5 rounded-lg border py-1.5 pr-1.5 pl-2.5 text-[13px]', p.ok ? 'border-line' : 'border-dashed border-line3 text-muted')}
          >
            {p.isDir ? <Folder size={13} className="flex-none text-muted" /> : <FileText size={13} className="flex-none text-muted" />}
            <button
              className={cx('max-w-[260px] truncate font-mono text-xs', p.ok ? 'hover:underline' : 'line-through')}
              disabled={!p.ok}
              onClick={() => void invoke('ui.revealPath', `${project.path}/${p.path}`).then((ok) => !ok && toast.error(t('File not found')))}
            >
              {p.path}
              {p.isDir ? '/' : ''}
            </button>
            {!p.ok && <span className="text-[11px] text-faint">{t('missing')}</span>}
            <button aria-label={t('Unpin {path}', { path: p.path })} title={t('Unpin', undefined, 'unpin')} onClick={() => void unpin(p.path)} className="flex h-5 w-5 items-center justify-center rounded text-faint hover:bg-hover hover:text-ink">
              <X size={12} />
            </button>
          </span>
        ))}
        <button onClick={() => void pick()} className="flex items-center gap-1 rounded-lg border border-dashed border-line3 px-2.5 py-1.5 text-[13px] text-muted hover:text-ink" data-testid="pin-add">
          <Pin size={12} /> {t('Pin file …')}
        </button>
      </div>
    </div>
  )
}

export function StorageSection({ project }: { project: Project }) {
  const storage = useApi('projects.storage', [project.id], (e) => e.type === 'project.updated' && e.projectId === project.id)
  const [cleaning, setCleaning] = useState(false)
  const s = storage.data
  const orphans = (s?.worktrees ?? []).filter((w) => !w.inUse)
  const removable = orphans.filter((w) => w.removable)
  return (
    <div className="flex flex-col gap-2" data-testid="project-storage">
      <div className="flex items-center gap-2">
        <span className="text-[14px] font-medium">{t('Storage')}</span>
        {s && <span className="text-[13px] text-muted">{t('{size} in the data folder', { size: formatBytes(s.total) })}</span>}
        <button aria-label={t('Recalculate')} title={t('Recalculate')} onClick={storage.reload} className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink">
          <RefreshCw size={13} className={storage.loading ? 'animate-spin' : ''} />
        </button>
      </div>
      {storage.loading && !s && (
        <span className="flex items-center gap-2 text-[13px] text-muted">
          <Spinner /> {t('Calculating sizes …')}
        </span>
      )}
      {storage.error && <span className="text-xs text-danger">{storage.error}</span>}
      {s && (
        <div className="grid grid-cols-2 gap-2">
          {s.entries.map((e) => (
            <div key={e.key} className="flex flex-col gap-0.5 rounded-xl border border-line px-3 py-2.5" title={e.detail}>
              <span className="flex items-baseline gap-2 text-[13px]">
                <span className="font-medium">{e.label}</span>
                <span className="ml-auto font-mono text-xs text-text2">{formatBytes(e.bytes)}</span>
              </span>
              <span className="truncate text-xs text-muted">{e.detail}</span>
            </div>
          ))}
        </div>
      )}
      {s && orphans.length > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-line bg-raised px-3 py-2.5 text-[13px]">
          <HardDrive size={14} className="flex-none text-muted" />
          <span className="min-w-0 flex-1">
            {tn(orphans.length, '{count} orphaned worktree', '{count} orphaned worktrees')} · {formatBytes(orphans.reduce((n, w) => n + w.bytes, 0))}
            <span className="text-muted"> – {t('{count} of them can be cleaned up', { count: removable.length })}</span>
          </span>
          <Button size="sm" onClick={() => setCleaning(true)} data-testid="worktrees-clean-open">
            {t('Clean up orphaned worktrees …')}
          </Button>
        </div>
      )}
      {cleaning && s && <CleanWorktreesDialog projectId={project.id} list={orphans} onClose={() => setCleaning(false)} onDone={storage.reload} />}
    </div>
  )
}

function CleanWorktreesDialog({ projectId, list, onClose, onDone }: { projectId: string; list: WorktreeInfo[]; onClose: () => void; onDone: () => void }) {
  const [sel, setSel] = useState<Set<string>>(() => new Set(list.filter((w) => w.removable).map((w) => w.path)))
  const [busy, setBusy] = useState(false)
  const toggle = (p: string) =>
    setSel((cur) => {
      const n = new Set(cur)
      if (n.has(p)) n.delete(p)
      else n.add(p)
      return n
    })
  const run = async () => {
    setBusy(true)
    const res = await act('projects.cleanWorktrees', projectId, [...sel])
    setBusy(false)
    if (!res) return
    onDone()
    onClose()
    if (res.removed.length) toast.success(tn(res.removed.length, '{count} worktree removed – branches are kept', '{count} worktrees removed – branches are kept'))
    if (res.skipped.length) toast.error(t('{count} skipped: {reason}', { count: res.skipped.length, reason: res.skipped[0].reason }))
  }
  return (
    <Modal
      title={t('Clean up orphaned worktrees')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="danger" disabled={!sel.size || busy} onClick={run} data-testid="worktrees-clean-confirm">
            <Trash2 size={13} /> {busy ? t('Removing …') : t('Remove {count}', { count: sel.size })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="worktrees-clean-dialog">
        <span className="text-[13px] leading-normal text-muted">
          {t('Only {product} worktrees that git knows, that no thread uses anymore and that have no unsaved changes are removed. The branches stay in the repo; the project folder is not touched.', { product: PRODUCT_NAME })}
        </span>
        <div className="flex flex-col gap-1.5">
          {list.map((w) => (
            <label key={w.path} className={cx('flex items-start gap-2.5 rounded-xl border border-line px-3 py-2.5 text-[13px]', !w.removable && 'opacity-60')} title={w.path}>
              <Checkbox className="mt-0.5" disabled={!w.removable} checked={sel.has(w.path)} onChange={() => toggle(w.path)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline gap-2">
                  <span className="truncate font-medium">{w.threadTitle ?? w.name}</span>
                  <span className="ml-auto flex-none font-mono text-xs text-text2">{formatBytes(w.bytes)}</span>
                </span>
                {w.branch && <span className="truncate font-mono text-xs text-muted">{w.branch}</span>}
                <span className="text-xs text-muted">{w.reason}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  )
}
