// Runa's message in the project chat: her opinion, objections with evidence and what can follow from it.
import type { Message } from '@shared/types'
import type { RunaMessageMeta } from '@shared/api/runa'
import { Check, CornerDownRight } from 'lucide-react'
import { t } from '@shared/i18n'
import { run, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { Markdown } from '../Markdown'
import { Button } from '../ui'
import { RunaAvatar } from './RunaFigure'
import { roleInfo, stayWithIt, wantTask } from './runaState'

export function RunaMessage({ m, meta, locked }: { m: Message; meta: RunaMessageMeta; locked: boolean }) {
  const s = useStore()
  const brief = useApi('runa.brief', [m.projectId], (e) => e.type === 'runa.updated' && (!e.projectId || e.projectId === m.projectId))
  const mandate = brief.data?.mandate
  const canHand = !meta.handedOver && (!!meta.toCoordinator || meta.objections.length > 0)
  const canStay = meta.called && brief.data && (!mandate || mandate.status === 'paused') && meta.verdict !== 'reached'
  const stay = () => {
    if (brief.data?.goal) return void stayWithIt(m.projectId, brief.data.goal)
    // Without a goal she does not know when to stop: ask for it in the form
    wantTask(m.projectId)
    s.go('runa')
  }
  return (
    <div className="flex max-w-[600px] gap-3" data-testid="runa-message" data-verdict={meta.verdict}>
      <RunaAvatar size={34} className="mt-0.5 self-start" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="read-[12px] leading-[1.35] text-muted">{meta.role ? t('Runa as {role}', { role: roleInfo(meta.role).name }) : 'Runa'}</span>
        {meta.headline && <div className="selectable read-[15px] leading-[1.45] font-medium">{meta.headline}</div>}
        {meta.text && <Markdown text={meta.text} />}
        {meta.objections.length > 0 && (
          <ol className="flex flex-col gap-1.5">
            {meta.objections.map((o, i) => (
              <li key={i} className="flex gap-2.5 rounded-xl border border-line px-3 py-2">
                <span className="read-[13px] font-medium text-accent tabular-nums">{i + 1}</span>
                <span className="selectable flex min-w-0 flex-col gap-0.5">
                  <span className="read-[14px] leading-[1.45]">{o.text}</span>
                  <span className="read-[12px] leading-[1.4] break-words text-muted">{o.evidence}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {meta.goalProposal && (
          <div className="flex flex-col gap-2 rounded-xl bg-raised px-3 py-2.5">
            <span className="read-[12px] text-muted">{t('Suggested goal for the project')}</span>
            <span className="selectable read-[14px] leading-[1.5]">{meta.goalProposal}</span>
            {meta.goalSaved ? (
              <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
                <Check size={14} /> {t('Saved as the goal')}
              </span>
            ) : (
              <Button size="sm" className="w-fit" disabled={locked} onClick={() => void run('runa.acceptGoal', m.id)}>
                {t('Save as goal')}
              </Button>
            )}
          </div>
        )}
        {meta.handedOver && (
          <span className="flex items-center gap-1.5 read-[12.5px] text-muted">
            <CornerDownRight size={13} /> {t('Passed on to the coordinator')}
          </span>
        )}
        {!locked && (canHand || canStay) && (
          <div className="flex flex-wrap gap-2">
            {canHand && (
              <Button size="sm" variant="primary" onClick={() => void run('runa.handOver', m.id)}>
                {t('Give it to the coordinator')}
              </Button>
            )}
            {canStay && (
              <Button size="sm" onClick={stay}>
                {t('Stay with it until the goal is reached')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
