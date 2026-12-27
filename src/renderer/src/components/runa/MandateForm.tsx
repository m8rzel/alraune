// "Give a task": which project, which role, until when – one sentence plus a few choices.
import { useEffect, useState } from 'react'
import { Check, Plus, ShieldCheck, X } from 'lucide-react'
import { RUNA_RIGHTS, RUNA_ROLES, RUNA_TONES, type RunaMandate, type RunaMandateInput, type RunaRole } from '@shared/api/runa'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { Select } from '../controls'
import { Button, Field, IconButton, inputCls, textareaCls } from '../ui'
import { quickMandate, rightsInfo, roleInfo, toneName } from './runaState'

const ROUNDS = [3, 6, 10, 20]

function Choice({ on, title, text, wide, onClick }: { on: boolean; title: string; text?: string; wide?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cx('flex flex-1 flex-col gap-0.5 rounded-xl border px-3 py-2.5 text-left transition-colors', wide ? 'basis-[45%]' : 'basis-[30%]', on ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover')}
    >
      <span className="text-[13px] font-medium">{title}</span>
      {text && <span className="text-[12px] leading-[1.4] text-muted">{text}</span>}
    </button>
  )
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={label}>
      <span className="text-[13px] font-medium">{label}</span>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  )
}

export function MandateForm({ projectId, mandates, onProject, onRole, onSaved }: { projectId: string | null; mandates: RunaMandate[]; onProject: (id: string) => void; onRole: (r: RunaRole) => void; onSaved: () => void }) {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived && !p.lockedByDevice)
  const brief = useApi('runa.brief', projectId ? [projectId] : null)
  const [v, setV] = useState<RunaMandateInput | null>(null)
  const [saving, setSaving] = useState(false)
  const set = (patch: Partial<RunaMandateInput>) => setV((x) => x && { ...x, ...patch })

  // Existing task, else the project's goal: nothing has to be explained twice
  useEffect(() => {
    if (!projectId || !brief.data) return
    const m = brief.data.mandate
    setV(m ? { projectId, role: m.role, persona: m.persona, tone: m.tone, goal: m.goal, done: m.done, rights: m.rights, maxRounds: m.maxRounds } : quickMandate(projectId, brief.data.goal ?? ''))
  }, [projectId, brief.data])
  useEffect(() => {
    if (v) onRole(v.role)
  }, [v?.role])

  const existing = mandates.some((m) => m.projectId === projectId)
  const save = async () => {
    if (!v) return
    setSaving(true)
    const ok = await act('runa.mandate.save', v)
    setSaving(false)
    if (ok) onSaved()
  }
  return (
    <div className="flex flex-col gap-5" data-testid="runa-form">
      <Field label={t('Project')}>
        <Select label={t('Project')} value={projectId ?? ''} onChange={onProject} options={[...(projectId ? [] : [{ value: '', label: t('Choose a project') }]), ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
      </Field>
      {v && (
        <>
          <Field label={t('Stay with it until …')} hint={brief.data?.goal && v.goal === brief.data.goal ? t('This is the goal from the project, you do not have to explain it again.') : undefined}>
            <textarea className={textareaCls} rows={3} value={v.goal} onChange={(e) => set({ goal: e.target.value })} placeholder={t('e.g. the checkout works without errors')} />
          </Field>
          <Group label={t('Which role should she play?')}>
            {RUNA_ROLES.map((r) => (
              <Choice key={r} wide on={v.role === r} title={roleInfo(r).name} text={roleInfo(r).text} onClick={() => set({ role: r })} />
            ))}
          </Group>
          <Field label={t('In your own words (optional)')}>
            <input className={inputCls} value={v.persona} onChange={(e) => set({ persona: e.target.value })} placeholder={t('e.g. Think like the owner of a small café.')} />
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">{t('It is only done when')}</span>
            {v.done.map((d, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <Check size={14} className="flex-none text-accent" />
                <input className={inputCls} aria-label={t('Condition {n}', { n: i + 1 })} value={d} autoFocus={!d} onChange={(e) => set({ done: v.done.map((x, k) => (k === i ? e.target.value : x)) })} placeholder={t('e.g. an order goes through from start to finish')} />
                <IconButton label={t('Remove')} onClick={() => set({ done: v.done.filter((_, k) => k !== i) })}>
                  <X size={14} />
                </IconButton>
              </div>
            ))}
            {v.done.length < 12 && (
              <button type="button" className="flex w-fit items-center gap-1.5 rounded-lg py-1 text-[13px] text-link hover:underline" onClick={() => set({ done: [...v.done, ''] })}>
                <Plus size={14} /> {t('Add a condition')}
              </button>
            )}
          </div>
          <Group label={t('What may she do on her own?')}>
            {RUNA_RIGHTS.map((r) => (
              <Choice key={r} on={v.rights === r} title={rightsInfo(r).name} text={rightsInfo(r).text} onClick={() => set({ rights: r })} />
            ))}
          </Group>
          <Group label={t('How hard does she push?')}>
            {RUNA_TONES.map((x) => (
              <Choice key={x} on={v.tone === x} title={toneName(x)} onClick={() => set({ tone: x })} />
            ))}
          </Group>
          <Field label={t('Asks you after')}>
            <Select
              label={t('Asks you after')}
              value={String(v.maxRounds)}
              onChange={(n) => set({ maxRounds: Number(n) })}
              options={[...new Set([...ROUNDS, v.maxRounds])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: t('{n} rounds without reaching the goal', { n }) }))}
            />
          </Field>
          <div className="flex items-start gap-2 rounded-xl bg-raised px-3 py-2.5 text-[12.5px] leading-[1.5] text-muted">
            <ShieldCheck size={15} className="mt-0.5 flex-none" />
            {t('Never without your yes: applying changes, publishing, spending money, sending messages, deleting data.')}
          </div>
          <div className="flex gap-2">
            <Button variant="primary" disabled={!v.goal.trim() || saving} onClick={() => void save()}>
              {existing ? t('Save task') : t('Give the task')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
