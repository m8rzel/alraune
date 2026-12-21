// Thread in ein anderes Projekt verschieben: Zielprojekte mit Begründung, warum (nicht), und was mit Worktree/Branch passiert.
import { useState } from 'react'
import { t } from '@shared/i18n'
import { FolderInput } from 'lucide-react'
import type { Thread } from '@shared/types'
import { act, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { Button, Empty, Modal, ProjectIcon, Spinner } from './ui'

export function MoveThreadDialog({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const s = useStore()
  const targets = useApi('threads.moveTargets', [thread.id])
  const [pick, setPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const list = targets.data ?? []
  const chosen = list.find((x) => x.projectId === pick && !x.blocked) ?? null

  const move = async () => {
    if (!chosen) return
    setBusy(true)
    const res = await act('threads.move', thread.id, chosen.projectId)
    setBusy(false)
    if (!res) return
    onClose()
    s.reloadProjects()
    toast.success(t('“{thread}” is now in “{project}”', { thread: thread.title, project: chosen.name }))
    s.openThread(chosen.projectId, thread.id, thread.title)
  }

  return (
    <Modal
      title={t('Move to another project')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!chosen || busy} onClick={move} data-testid="move-thread-confirm">
            {busy ? t('Moving …') : t('Move')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="move-thread-dialog">
        <span className="text-[13px] leading-normal text-muted">
          {t('Messages, decisions, costs and artifacts of “{thread}” move along. Nothing is deleted in the project folder.', { thread: thread.title })}
        </span>
        {targets.loading && !targets.data && (
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> {t('Checking target projects …')}
          </span>
        )}
        {targets.error && <span className="text-[13px] text-danger">{targets.error}</span>}
        {targets.data && list.length === 0 && <Empty title={t('No other project', undefined, 'move')}>{t('Create another project first.')}</Empty>}
        <div className="flex flex-col gap-1.5">
          {list.map((target) => (
            <button
              key={target.projectId}
              disabled={!!target.blocked}
              title={target.blocked ?? undefined}
              onClick={() => setPick(target.projectId)}
              className={cx(
                'flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed',
                pick === target.projectId ? 'border-line3 bg-hover' : 'border-line hover:bg-hover',
                target.blocked && 'opacity-60 hover:bg-transparent'
              )}
            >
              <ProjectIcon name={target.name} color={target.color} size={26} id={target.projectId} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[14px] font-medium">{target.name}</span>
                <span className={cx('text-xs leading-normal', target.blocked ? 'text-muted' : 'text-text2')}>{target.blocked ?? target.note}</span>
              </span>
              {pick === target.projectId && !target.blocked && <FolderInput size={15} className="mt-1 flex-none text-muted" />}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}
