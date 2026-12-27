// Runa's message in the project chat: lilac bubble with her opinion, objections with evidence and what can follow from it.
import type { Message } from '@shared/types'
import type { RunaMessageMeta } from '@shared/api/runa'
import { Check, CornerDownRight } from 'lucide-react'
import { t } from '@shared/i18n'
import { run, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { Markdown } from '../Markdown'
import { RunaButton } from './parts'
import { RunaBadge } from './RunaFigure'
import { roleInfo, stayWithIt, useSentAway, wantTask } from './runaState'

export function RunaMessage({ m, meta, locked }: { m: Message; meta: RunaMessageMeta; locked: boolean }) {
  const s = useStore()
  // Chat of another computer: her tasks and buttons are over there
  const there = s.peerProjects.some((p) => p.id === m.projectId)
  const off = locked || there
  const brief = useApi('runa.brief', there ? null : [m.projectId], (e) => e.type === 'runa.updated' && (!e.projectId || e.projectId === m.projectId))
  const [sentAway, sendAway] = useSentAway(m.projectId)
  const mandate = brief.data?.mandate
  const thanked = !!sentAway && sentAway > m.createdAt
  const canHand = !thanked && !meta.handedOver && (!!meta.toCoordinator || meta.objections.some((o) => !o.withdrawn))
  const canStay = !thanked && meta.called && brief.data && (!mandate || mandate.status === 'paused') && meta.verdict !== 'reached'
  const stay = () => {
    if (brief.data?.goal) return void stayWithIt(m.projectId, brief.data.goal)
    // Without a goal she does not know when to stop: ask for it in the form
    wantTask(m.projectId)
    s.go('runa')
  }
  return (
    <div className="flex max-w-[640px] items-start gap-3" data-testid="runa-message" data-verdict={meta.verdict}>
      <RunaBadge size={44} mood={meta.verdict === 'back' ? 'challenge' : meta.verdict === 'reached' ? 'happy' : undefined} />
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 rounded-[4px_18px_18px_18px] bg-runa px-[18px] py-3.5">
        <span className="read-[12px] leading-[1.35] font-semibold text-runa-ink">{meta.role ? t('Runa as {role}', { role: roleInfo(meta.role).name }) : 'Runa'}</span>
        {meta.headline && <p className="selectable m-0 font-display read-[19px] leading-[1.35] font-semibold">{meta.headline}</p>}
        {meta.text && <Markdown text={meta.text} />}
        {meta.objections.length > 0 && (
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {meta.objections.map((o, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-surface px-3.5 py-[11px]">
                <b className="self-start font-display read-[15px] leading-[1.4] text-runa-ink">{i + 1}</b>
                <span className="selectable flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
                  <span className="read-[14px] leading-[1.45]">{o.text}</span>
                  <span className="read-[12px] leading-[1.4] break-words text-muted">{o.evidence}</span>
                </span>
                {o.withdrawn ? (
                  <span className="rounded-[7px] bg-ok-bg px-2 py-[3px] text-[12px] font-semibold text-ok">{t('I take it back')}</span>
                ) : (
                  meta.handedOver && <span className="rounded-[7px] bg-danger-bg2 px-2 py-[3px] text-[12px] font-semibold text-danger">{t('Goes back')}</span>
                )}
              </li>
            ))}
          </ol>
        )}
        {meta.goalProposal && (
          <div className="flex flex-col gap-2 rounded-xl bg-surface px-3.5 py-[11px]">
            <span className="read-[12px] text-muted">{t('Suggested goal for the project')}</span>
            <span className="selectable read-[14px] leading-[1.5]">{meta.goalProposal}</span>
            {meta.goalSaved ? (
              <span className="flex items-center gap-1.5 text-[12.5px] text-muted">
                <Check size={14} /> {t('Saved as the goal')}
              </span>
            ) : (
              <RunaButton className="w-fit" disabled={off} onClick={() => void run('runa.acceptGoal', m.id)}>
                {t('Save as goal')}
              </RunaButton>
            )}
          </div>
        )}
        {meta.handedOver && (
          <span className="flex items-center gap-1.5 read-[12.5px] text-muted">
            <CornerDownRight size={13} /> {t('Passed on to the coordinator')}
          </span>
        )}
        {!off && (canHand || canStay) && (
          <div className="flex flex-wrap gap-2 pt-0.5">
            {canHand && (
              <RunaButton kind="blue" onClick={() => void run('runa.handOver', m.id)}>
                {t('Give it to the coordinator')}
              </RunaButton>
            )}
            {canStay && (
              <RunaButton kind={canHand ? 'plain' : 'blue'} onClick={stay}>
                {t('Stay with it until the goal is reached')}
              </RunaButton>
            )}
            {canStay && <RunaButton onClick={sendAway}>{t('Thanks, that is enough')}</RunaButton>}
          </div>
        )}
      </div>
    </div>
  )
}
