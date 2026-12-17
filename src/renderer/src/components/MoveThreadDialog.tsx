// Thread in ein anderes Projekt verschieben: Zielprojekte mit Begründung, warum (nicht), und was mit Worktree/Branch passiert.
import { useState } from 'react'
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
  const chosen = list.find((t) => t.projectId === pick && !t.blocked) ?? null

  const move = async () => {
    if (!chosen) return
    setBusy(true)
    const res = await act('threads.move', thread.id, chosen.projectId)
    setBusy(false)
    if (!res) return
    onClose()
    s.reloadProjects()
    toast.success(`„${thread.title}“ ist jetzt in „${chosen.name}“`)
    s.openThread(chosen.projectId, thread.id, thread.title)
  }

  return (
    <Modal
      title="In ein anderes Projekt verschieben"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!chosen || busy} onClick={move} data-testid="move-thread-confirm">
            {busy ? 'Verschiebe …' : 'Verschieben'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="move-thread-dialog">
        <span className="text-[13px] leading-normal text-muted">
          Nachrichten, Entscheidungen, Kosten und Artefakte von „{thread.title}“ ziehen mit um. Im Projektordner wird nichts gelöscht.
        </span>
        {targets.loading && !targets.data && (
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> Prüfe Zielprojekte …
          </span>
        )}
        {targets.error && <span className="text-[13px] text-danger">{targets.error}</span>}
        {targets.data && list.length === 0 && <Empty title="Kein anderes Projekt">Lege erst ein weiteres Projekt an.</Empty>}
        <div className="flex flex-col gap-1.5">
          {list.map((t) => (
            <button
              key={t.projectId}
              disabled={!!t.blocked}
              title={t.blocked ?? undefined}
              onClick={() => setPick(t.projectId)}
              className={cx(
                'flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed',
                pick === t.projectId ? 'border-line3 bg-hover' : 'border-line hover:bg-hover',
                t.blocked && 'opacity-60 hover:bg-transparent'
              )}
            >
              <ProjectIcon name={t.name} color={t.color} size={26} id={t.projectId} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[14px] font-medium">{t.name}</span>
                <span className={cx('text-xs leading-normal', t.blocked ? 'text-muted' : 'text-text2')}>{t.blocked ?? t.note}</span>
              </span>
              {pick === t.projectId && !t.blocked && <FolderInput size={15} className="mt-1 flex-none text-muted" />}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  )
}
