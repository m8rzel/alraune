// Runa in the project's side panel: call her in or send her away, what she already knows; with a task the round she is in.
import type { ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import type { Project } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import type { RunaBrief, RunaMandate } from '@shared/api/runa'
import { t, tn } from '@shared/i18n'
import { run, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { useProjectData } from '../../views/project/ProjectData'
import { confirmDialog } from '../controls'
import { Spinner } from '../ui'
import { RunaButton } from './parts'
import { RunaFigure } from './RunaFigure'
import { diary, mandateState, moodOf, moodOfMandate, useRuna, useSentAway, wantTask } from './runaState'

const HOUR = 3_600_000
const since = (iso: string | null | undefined) => (iso ? Date.now() - new Date(iso).getTime() : Infinity)
const h3 = 'm-0 text-[14px] leading-[1.35] font-semibold'

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="selectable m-0 text-[14px] leading-[1.45] font-medium">{children}</dd>
    </div>
  )
}

export function RunaPanel({ project }: { project: Project }) {
  const s = useStore()
  const { threads } = useProjectData()
  const runa = useRuna()
  // The goal also changes when someone edits the goal document
  const brief = useApi('runa.brief', [project.id], (e) => e.type === 'runa.updated' || e.type === 'memory.updated')
  const [sentAway, sendAway] = useSentAway(project.id)
  const b = brief.data
  const o = runa.data
  if (!b || !o)
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    )
  const m = b.mandate
  const busy = o.busy.includes(project.id)
  const locked = !!project.lockedByDevice
  const last = o.log.find((e) => e.projectId === project.id && e.kind !== 'idle' && e.kind !== 'error')
  const edit = () => {
    wantTask(project.id)
    s.go('runa')
  }
  const end = async () => {
    // Conditions and wording of the task would be gone
    if (m && (m.done.length || m.persona) && !(await confirmDialog(t('Runa no longer looks after “{name}” on her own. You can still call her in.', { name: project.name }), { title: t('End the task?'), confirmLabel: t('End the task') }))) return
    if (m) await run('runa.mandate.end', project.id)
    sendAway()
  }
  if (m && m.status !== 'paused' && (m.round > 0 || m.status === 'waiting')) return <Round m={m} busy={busy} heads={b.heads} last={last?.kind} project={project} locked={locked} review={threads.some((x) => x.status === 'review')} onEdit={edit} onEnd={() => void end()} />

  const stays = m && m.status !== 'paused'
  const here = !stays && since(last?.createdAt) < 24 * HOUR && !(sentAway && last && sentAway > last.createdAt)
  const left = !stays && !here && since(sentAway) < HOUR
  const goal = (m?.goal ?? '').trim().replace(/[.!]$/, '')
  const [title, sub] = busy
    ? [t('Runa is having a look'), t('Her answer appears in the chat.')]
    : m?.status === 'reached'
      ? [t('Goal reached'), diary(m.note).head]
      : stays
        ? [t('Runa stays with it'), t('Until: {goal}', { goal })]
        : m
          ? [t('Runa is taking a break'), t('Until: {goal}', { goal })]
          : here
            ? [t('Runa is here'), t('She has already looked at the project.')]
            : left
              ? [t('See you next time'), t('Runa has withdrawn.')]
              : [t('Runa is not here'), t('Call her in when you want a second opinion.')]
  const mood = busy ? 'think' : stays ? moodOfMandate(m, false, last?.kind) : here ? moodOf(o, project.id) : 'sleep'
  const running = threads.filter((x) => x.status === 'running' || x.status === 'queued').length
  const review = threads.filter((x) => x.status === 'review').length
  const now = [running && t('{n} in progress', { n: running }), review && t('{n} ready for review', { n: review })].filter(Boolean).join(', ')
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-4" data-testid="runa-panel">
      <div className="flex h-fit min-h-full w-full flex-col gap-4 rounded-3xl bg-runa px-[22px] py-6">
        <div className="flex min-h-[72px] flex-col gap-1 text-center">
          <h2 className="m-0 font-display text-[20px] leading-[1.3] font-semibold text-balance">{title}</h2>
          <span className="line-clamp-3 text-[13px] leading-[1.45] text-text2">{sub}</span>
        </div>
        <RunaFigure className="h-[300px] w-full flex-none" mood={mood} role={m?.role} leaves={m ? [mandateState(m, busy).leaf] : ['work', 'work', 'wait', 'calm']} />
        {busy ? (
          <RunaButton big kind="lilac" onClick={() => void run('runa.stop', project.id)}>
            {t('Stop')}
          </RunaButton>
        ) : stays || here ? (
          <RunaButton big kind="lilac" disabled={locked} onClick={() => void end()}>
            {t('Send Runa away again')}
          </RunaButton>
        ) : m ? (
          <RunaButton big kind="blue" disabled={locked} onClick={() => void run('runa.mandate.setActive', project.id, true)}>
            {t('Go on')}
          </RunaButton>
        ) : (
          <RunaButton big kind="blue" disabled={locked} onClick={() => void run('runa.ask', project.id)}>
            {t('Call Runa in')}
          </RunaButton>
        )}
        <section className="flex flex-col gap-3 rounded-2xl bg-surface px-[18px] py-4">
          <h3 className={h3}>{t('What she already knows')}</h3>
          <dl className="m-0 flex flex-col gap-3">
            <Fact label={t('Goal', undefined, 'runa')}>{b.goal ?? <span className="font-normal text-muted">{t('No goal yet. Call her in, she will suggest one.')}</span>}</Fact>
            {b.decided && <Fact label={t('Decided by you')}>{b.decided}</Fact>}
            {b.milestones.total > 0 && <Fact label={t('Milestones')}>{t('{done} of {total} reached', b.milestones)}</Fact>}
            <Fact label={t('Current state')}>{now || t('Nothing is running right now')}</Fact>
          </dl>
        </section>
        <button type="button" onClick={edit} className="self-center text-[13px] text-text2 underline decoration-line3 underline-offset-4 hover:text-ink">
          {m ? t('Change task') : t('Give a task')}
        </button>
      </div>
    </div>
  )
}

/** With a task that is under way: which round, what is still missing, who checks whom. */
function Round({ m, busy, heads, last, project, locked, review, onEdit, onEnd }: { m: RunaMandate; busy: boolean; heads: RunaBrief['heads']; last?: Parameters<typeof moodOfMandate>[2]; project: Project; locked: boolean; review: boolean; onEdit: () => void; onEnd: () => void }) {
  const waits = m.status === 'waiting'
  const enough = async () => {
    // Your own click, so the coordinator gets it as your word
    if (await run('chat.send', project.id, t('That is enough for me. Please apply it.'))) void run('runa.mandate.end', project.id)
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto p-6" data-testid="runa-panel">
      <div className="flex items-center gap-3.5">
        <RunaFigure className="h-[116px] w-[104px] flex-none overflow-hidden rounded-[18px] bg-runa" mood={moodOfMandate(m, busy, last)} role={m.role} leaves={[mandateState(m, busy).leaf]} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="m-0 font-display text-[18px] leading-[1.3] font-semibold">{waits ? t('Runa needs you') : m.status === 'reached' ? t('Goal reached') : t('Round {round} of {max}', { round: m.round, max: m.maxRounds })}</h2>
          <span className="text-[13px] leading-[1.45] text-text2">{waits || m.status === 'reached' ? diary(m.note).head : tn(m.maxRounds, 'After one round without a result she asks you.', 'After {count} rounds without a result she asks you.')}</span>
        </div>
      </div>
      <section className="flex flex-col gap-3">
        <h3 className={h3}>{t('It is only done when')}</h3>
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {(m.done.length ? m.done : [m.goal]).map((d, i) => {
            const met = m.status === 'reached' || (m.done.length ? m.met[i] : false)
            const judged = m.status === 'reached' || (m.done.length > 0 && m.met.length > 0)
            return (
              <li key={i} className="flex gap-2.5 text-[14px] leading-[1.45]">
                {met ? (
                  <Check size={18} strokeWidth={2.2} className="mt-px flex-none text-ok" aria-label={t('proven')} />
                ) : judged ? (
                  <X size={18} strokeWidth={2.2} className="mt-px flex-none text-danger" aria-label={t('still open')} />
                ) : (
                  <span className="mx-[3px] mt-[5px] h-3 w-3 flex-none rounded-full border-[1.5px] border-faint" role="img" aria-label={t('not checked yet')} />
                )}
                <span className="selectable">{d}</span>
              </li>
            )
          })}
        </ul>
      </section>
      <section className="flex flex-col gap-2.5 rounded-2xl bg-raised p-4">
        <h3 className={h3}>{heads.builds === heads.checks ? t('One head for both') : t('Two different heads')}</h3>
        <p className="m-0 text-[13px] leading-[1.55] text-text2">
          {heads.builds === heads.checks
            ? t('{builds} has built it and also checks it. With a second harness she would see more.', { builds: HARNESS_LABELS[heads.builds] })
            : t('{builds} has built it, {checks} checks it. So the same model does not miss the same mistake twice.', { builds: HARNESS_LABELS[heads.builds], checks: HARNESS_LABELS[heads.checks] })}
        </p>
      </section>
      <div className="mt-auto flex flex-col gap-2">
        {review && (
          <RunaButton disabled={locked} onClick={() => void enough()}>
            {t('Enough for me, apply it')}
          </RunaButton>
        )}
        {m.status === 'active' ? (
          <RunaButton disabled={locked} onClick={() => void run('runa.mandate.setActive', project.id, false)}>
            {t('Pause Runa here')}
          </RunaButton>
        ) : (
          <RunaButton disabled={locked} onClick={() => void run('runa.mandate.setActive', project.id, true)}>
            {t('Go on')}
          </RunaButton>
        )}
        <span className="flex justify-center gap-5 pt-1 text-[13px] text-muted">
          <button type="button" className="hover:text-ink" onClick={onEdit}>
            {t('Change task')}
          </button>
          <button type="button" className="hover:text-ink" onClick={onEnd}>
            {t('End the task')}
          </button>
        </span>
      </div>
    </div>
  )
}
