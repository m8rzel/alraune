// Runa in the project's side panel: call her in, what she already knows, her task.
import type { ReactNode } from 'react'
import type { Project } from '@shared/types'
import { t } from '@shared/i18n'
import { run, useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { useStore } from '../../lib/store'
import { useProjectData } from '../../views/project/ProjectData'
import { Button, Spinner } from '../ui'
import { RunaFigure } from './RunaFigure'
import { mandateState, moodOf, rightsInfo, stayWithIt, useRuna, wantTask } from './runaState'

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[12px] text-muted">{label}</span>
      <span className="selectable text-[13.5px] leading-[1.5]">{children}</span>
    </div>
  )
}

export function RunaPanel({ project }: { project: Project }) {
  const s = useStore()
  const { threads } = useProjectData()
  const runa = useRuna()
  // The goal also changes when someone edits the goal document
  const brief = useApi('runa.brief', [project.id], (e) => e.type === 'runa.updated' || e.type === 'memory.updated')
  const b = brief.data
  if (!b || !runa.data)
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    )
  const m = b.mandate
  const busy = runa.data.busy.includes(project.id)
  const locked = !!project.lockedByDevice
  const state = m && mandateState(m, busy)
  const running = threads.filter((x) => x.status === 'running' || x.status === 'queued').length
  const review = threads.filter((x) => x.status === 'review').length
  const now = [running && t('{n} in progress', { n: running }), review && t('{n} ready for review', { n: review })].filter(Boolean).join(', ')
  const edit = () => {
    wantTask(project.id)
    s.go('runa')
  }
  const title = busy ? t('Runa is having a look') : m && m.status !== 'paused' ? state!.label : t('Get a second opinion')
  const sub = busy ? t('Her answer appears in the chat.') : m && m.status !== 'paused' ? m.note || t('Until: {goal}', { goal: m.goal }) : t('Runa knows the goal and looks at the current state. You can also write “@Runa” in the chat.')
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pt-2 pb-6" data-testid="runa-panel">
      <div className="flex flex-col items-center gap-2 text-center">
        <RunaFigure className="h-[250px] w-full max-w-[300px]" mood={moodOf(runa.data, project.id)} role={m?.role} leaves={[state?.leaf ?? 'calm', 'calm', 'calm']} />
        <span className="text-[16px] font-medium">{title}</span>
        <span className="max-w-[320px] text-[13px] leading-[1.5] text-muted">{sub}</span>
        {busy ? (
          <Button onClick={() => void run('runa.stop', project.id)}>{t('Stop')}</Button>
        ) : (
          <Button variant="primary" disabled={locked} onClick={() => void run('runa.ask', project.id)}>
            {t('Call Runa in')}
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-3 border-t border-line-soft pt-4">
        <span className="text-[13px] font-medium">{t('What she already knows')}</span>
        <Fact label={t('Goal', undefined, 'runa')}>{b.goal ?? <span className="text-muted">{t('No goal yet. Call her in, she will suggest one.')}</span>}</Fact>
        {b.milestones.total > 0 && <Fact label={t('Milestones')}>{t('{done} of {total} reached', b.milestones)}</Fact>}
        <Fact label={t('Current state')}>{now || t('Nothing is running right now')}</Fact>
      </div>
      <div className="flex flex-col gap-3 border-t border-line-soft pt-4">
        <span className="text-[13px] font-medium">{t('Her task here')}</span>
        {m ? (
          <>
            <Fact label={t('Until')}>{m.goal}</Fact>
            <Fact label={t('On her own')}>{rightsInfo(m.rights).text}</Fact>
            {m.lastLookAt && <Fact label={t('Last look')}>{relTime(m.lastLookAt)}</Fact>}
            <div className="flex flex-wrap gap-2">
              {m.status === 'active' ? (
                <Button size="sm" onClick={() => void run('runa.mandate.setActive', project.id, false)}>
                  {t('Pause')}
                </Button>
              ) : (
                <Button size="sm" disabled={locked} onClick={() => void run('runa.mandate.setActive', project.id, true)}>
                  {t('Go on')}
                </Button>
              )}
              <Button size="sm" onClick={edit}>
                {t('Change')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void run('runa.mandate.end', project.id)}>
                {t('End the task')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <span className="text-[13px] leading-[1.5] text-muted">{t('Without a task she only comes when you call her. With one she looks again by herself whenever something is finished, and asks you when she needs you.')}</span>
            <Button size="sm" className="w-fit" disabled={locked} onClick={() => (b.goal ? void stayWithIt(project.id, b.goal) : edit())}>
              {b.goal ? t('Stay with it until the goal is reached') : t('Give a task')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
