// "Give a task": one sentence with blanks (project, role, goal), role cards, conditions; on the right Runa with the rest.
import { useEffect, useState } from 'react'
import { Check, LockKeyhole, Plus, X } from 'lucide-react'
import { RUNA_INTERVALS, RUNA_ROLES, RUNA_TONES, type RunaMandateInput, type RunaOverview } from '@shared/api/runa'
import { EFFORT_LABELS, HARNESS_EFFORTS } from '@shared/api/phase2'
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { ProjectIcon, textareaCls } from '../ui'
import { Blank, Pick, RunaButton, Segmented } from './parts'
import { ROLE_PICTURE, RunaFigure } from './RunaFigure'
import { quickMandate, roleInfo, saying, toneName } from './runaState'

const ROUNDS = [3, 6, 10, 20]
const TONE_MOOD = { gentle: 'happy', clear: 'idle', strict: 'challenge' } as const
const h2 = 'text-[14px] leading-[1.35] font-semibold'

/** Sentence whose word order belongs to the translation; the blanks stand where the placeholders are. */
function Sentence({ blanks }: { blanks: Record<'project' | 'role' | 'goal', React.ReactNode> }) {
  const parts = t('Look after {project} as {role} and stay with it until {goal}', { project: '\u0001project\u0001', role: '\u0001role\u0001', goal: '\u0001goal\u0001' }).split('\u0001')
  return (
    <h1 className="m-0 max-w-[660px] font-display text-[30px] leading-[1.6] font-medium tracking-[-0.01em]">
      {parts.map((x, i) => (i % 2 ? <span key={i}>{blanks[x as keyof typeof blanks]}</span> : x))}
    </h1>
  )
}

export function MandateForm({ projectId, o, onProject, onSaved }: { projectId: string | null; o: RunaOverview; onProject: (id: string) => void; onSaved: () => void }) {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived && !p.lockedByDevice)
  const project = projects.find((p) => p.id === projectId)
  const brief = useApi('runa.brief', projectId ? [projectId] : null)
  const [v, setV] = useState<RunaMandateInput>(() => quickMandate(projectId ?? '', ''))
  const [saving, setSaving] = useState(false)
  const set = (patch: Partial<RunaMandateInput>) => setV((x) => ({ ...x, ...patch }))

  // Existing task, else the project's goal: nothing has to be explained twice
  useEffect(() => {
    if (!projectId || !brief.data) return
    const m = brief.data.mandate
    const goal = brief.data.goal ?? ''
    setV((x) => (m ? { projectId, role: m.role, persona: m.persona, tone: m.tone, goal: m.goal, done: m.done, maxRounds: m.maxRounds } : { ...x, projectId, goal, done: [] }))
  }, [projectId, brief.data])

  const existing = o.mandates.some((m) => m.projectId === projectId)
  const save = async () => {
    setSaving(true)
    const ok = await act('runa.mandate.save', v)
    setSaving(false)
    if (ok) onSaved()
  }
  const fromProject = !!brief.data?.goal && v.goal === brief.data.goal
  const heads = brief.data?.heads
  const fixed = o.settings.harness
  const checks = fixed ?? heads?.checks
  const harnesses = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const models = fixed ? [...new Set([...(harnesses.data?.find((h) => h.id === fixed)?.models ?? []), ...(o.settings.model ? [o.settings.model] : [])])] : []
  const never = [t('putting something live or publishing it'), t('spending money or sending messages'), t('deleting data')]

  return (
    <div className="flex min-h-full flex-col @[820px]:flex-row" data-testid="runa-form">
      <section className="flex min-w-0 flex-1 flex-col gap-7 px-9 pt-8 pb-7">
        <Sentence
          blanks={{
            project: (
              <Blank
                label={t('Project')}
                text={project?.name ?? t('a project')}
                items={projects.map((p) => ({ id: p.id, label: p.name, icon: <ProjectIcon id={p.id} name={p.name} color={p.color} size={18} />, checked: p.id === projectId, onSelect: () => onProject(p.id) }))}
              />
            ),
            role: (
              <Blank label={t('Role')} text={roleInfo(v.role).name}>
                {(close) => (
                  <label className="flex flex-col gap-2 text-[13px] font-medium">
                    {t('Describe the role in your own words (optional)')}
                    <textarea className={textareaCls} rows={3} autoFocus value={v.persona} onChange={(e) => set({ persona: e.target.value })} placeholder={t('e.g. Think like the owner of a small café.')} />
                    <RunaButton kind="blue" className="self-end" onClick={close}>
                      {t('Done')}
                    </RunaButton>
                  </label>
                )}
              </Blank>
            ),
            goal: (
              <Blank label={t('Stay with it until …')} text={v.goal.trim().replace(/[.!]$/, '') || t('the goal is reached')}>
                {(close) => (
                  <label className="flex flex-col gap-2 text-[13px] font-medium">
                    {t('Stay with it until …')}
                    <textarea className={textareaCls} rows={4} autoFocus value={v.goal} onChange={(e) => set({ goal: e.target.value })} placeholder={t('e.g. the checkout works without errors')} />
                    <RunaButton kind="blue" className="self-end" onClick={close}>
                      {t('Done')}
                    </RunaButton>
                  </label>
                )}
              </Blank>
            )
          }}
        />
        <p className="m-0 -mt-3.5 text-[14px] leading-[1.5] text-text2">
          {fromProject
            ? t('This is the goal from the project, you do not have to explain it again.')
            : v.goal.trim()
              ? t('Click on a coloured part of the sentence to change it.')
              : t('This project has no goal yet. Click on the last part of the sentence and write when it is done.')}
        </p>
        <section className="flex flex-col gap-3">
          <h2 className={h2}>{t('Which role should she play?')}</h2>
          <div role="radiogroup" aria-label={t('Which role should she play?')} className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2.5">
            {RUNA_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={v.role === r}
                onClick={() => set({ role: r })}
                className={cx('flex flex-col gap-1.5 rounded-2xl border-2 px-3 pt-2.5 pb-3.5 text-left', v.role === r ? 'border-runa-line bg-runa' : 'border-line bg-surface hover:bg-hover')}
              >
                <img src={ROLE_PICTURE[r]} alt="" draggable={false} className="h-[150px] w-full object-contain" />
                <b className="text-[14px] font-semibold">{roleInfo(r).name}</b>
                <span className="text-[12px] leading-[1.4] text-text2">{roleInfo(r).text}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="flex flex-wrap gap-7">
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-3">
            <h2 className={h2}>{t('It is only done when')}</h2>
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {v.done.map((d, i) => (
                <li key={i} className="group flex items-start gap-2.5 text-[14px] leading-[1.45]">
                  <Check size={18} strokeWidth={2} className="mt-px flex-none text-ok" />
                  <textarea
                    rows={1}
                    aria-label={t('Condition {n}', { n: i + 1 })}
                    value={d}
                    autoFocus={!d}
                    placeholder={t('e.g. an order goes through from start to finish')}
                    className="min-w-0 flex-1 resize-none rounded-md bg-transparent outline-none placeholder:text-faint focus:bg-hover"
                    style={{ fieldSizing: 'content' } as React.CSSProperties}
                    onChange={(e) => set({ done: v.done.map((x, k) => (k === i ? e.target.value.replace(/\n/g, ' ') : x)) })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                      e.preventDefault()
                      if (d.trim() && i === v.done.length - 1 && v.done.length < 12) set({ done: [...v.done, ''] })
                    }}
                  />
                  <button type="button" aria-label={t('Remove')} title={t('Remove')} onClick={() => set({ done: v.done.filter((_, k) => k !== i) })} className="flex-none rounded-md p-0.5 text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-ink">
                    <X size={15} />
                  </button>
                </li>
              ))}
              {v.done.length < 12 && (
                <li>
                  <button type="button" onClick={() => set({ done: [...v.done, ''] })} className="flex items-center gap-2.5 text-left text-[14px] leading-[1.45] text-muted hover:text-ink">
                    <Plus size={18} strokeWidth={1.8} className="flex-none" /> {t('Add a condition')}
                  </button>
                </li>
              )}
            </ul>
          </div>
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-3">
            <h2 className={h2}>{t('Never without your yes')}</h2>
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {never.map((x) => (
                <li key={x} className="flex items-start gap-2.5 text-[14px] leading-[1.45]">
                  <LockKeyhole size={18} strokeWidth={1.9} className="mt-px flex-none text-runa-ink" /> {x}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </section>
      <aside className="flex px-6 pb-6 @[820px]:w-[340px] @[820px]:flex-none @[820px]:py-5 @[820px]:pl-0">
        <div className="flex w-full flex-col gap-4 rounded-3xl bg-runa px-[22px] py-6">
          <p className="m-0 min-h-[84px] text-center font-display text-[19px] leading-[1.4] font-medium text-balance">{saying(v.role, v.tone)}</p>
          <RunaFigure className="h-[330px] w-full" mood={TONE_MOOD[v.tone]} role={v.role} leaves={['work']} cy={0.42} />
          <div className="flex flex-col gap-2">
            <span className="text-[13px] font-semibold">{t('How hard does she push?')}</span>
            <Segmented lilac label={t('How hard does she push?')} value={v.tone} options={RUNA_TONES.map((x) => ({ value: x, label: toneName(x) }))} onChange={(tone) => set({ tone })} />
          </div>
          <div className="flex flex-col gap-2 text-[13px] text-text2">
            <Row label={t('Looks')}>
              <Pick label={t('How often does she look?')} value={o.settings.intervalMinutes} options={RUNA_INTERVALS.map((n) => ({ value: n as number, label: t('every {count} minutes', { count: n }) }))} onChange={(n) => void act('runa.settings.save', { intervalMinutes: n })} />
            </Row>
            <Row label={t('Stops after')}>
              <Pick label={t('Stops after')} value={v.maxRounds} options={[...new Set([...ROUNDS, v.maxRounds])].sort((a, b) => a - b).map((n) => ({ value: n, label: t('{n} rounds without a result', { n }) }))} onChange={(maxRounds) => set({ maxRounds })} />
            </Row>
            <Row label={t('Checked with')}>
              <Pick
                label={t('Checked with')}
                value={o.settings.harness ?? ''}
                options={[
                  { value: '', label: !checks || !heads ? t('Automatic') : checks === heads.builds ? HARNESS_LABELS[checks] : t('{checks}, built by {builds}', { checks: HARNESS_LABELS[checks], builds: HARNESS_LABELS[heads.builds] }) },
                  ...HARNESS_IDS.map((h) => ({ value: h as string, label: HARNESS_LABELS[h] }))
                ]}
                onChange={(h) => void act('runa.settings.save', { harness: (h || null) as HarnessId | null })}
              />
            </Row>
            {models.length > 0 && (
              <Row label={t('Model')}>
                <Pick
                  label={t('Model')}
                  value={o.settings.model ?? ''}
                  options={[{ value: '', label: t('Default') }, ...models.map((m) => ({ value: m, label: m }))]}
                  onChange={(m) => void act('runa.settings.save', { model: m || null })}
                />
              </Row>
            )}
            {fixed && HARNESS_EFFORTS[fixed].length > 0 && (
              <Row label={t('Effort')}>
                <Pick
                  label={t('Effort')}
                  value={o.settings.effort ?? ''}
                  options={[{ value: '', label: t('Default') }, ...HARNESS_EFFORTS[fixed].map((e) => ({ value: e, label: EFFORT_LABELS[e] ? t(EFFORT_LABELS[e]) : e }))]}
                  onChange={(e) => void act('runa.settings.save', { effort: e || null })}
                />
              </Row>
            )}
          </div>
          <RunaButton big kind="blue" disabled={!projectId || !v.goal.trim() || saving} onClick={() => void save()}>
            {existing ? t('Save task') : t('Give the task')}
          </RunaButton>
        </div>
      </aside>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="flex-none">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  )
}
