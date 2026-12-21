import { useState } from 'react'
import { t } from '@shared/i18n'
import type { HarnessId, RoutingRule } from '@shared/types'
import { HARNESS_LABELS, TASK_KINDS, TASK_KIND_LABELS } from '@shared/types'
import { act, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { HarnessChoice, HarnessLogo } from './HarnessLogo'
import { Button, Field, inputCls, Modal, Switch } from './ui'
import { Select } from './controls'

const HARNESSES = Object.keys(HARNESS_LABELS) as HarnessId[]

/** Regel anlegen oder bearbeiten (routing.saveRule). */
export function RuleDialog({ rule, defaultProjectId, onClose, onSaved }: { rule?: RoutingRule; defaultProjectId?: string | null; onClose: () => void; onSaved?: (r: RoutingRule) => void }) {
  const harnessList = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const s = useStore()
  const [taskKind, setTaskKind] = useState(rule?.taskKind ?? 'code')
  const [label, setLabel] = useState(rule?.label ?? '')
  const [harness, setHarness] = useState<HarnessId>(rule?.harness ?? 'claude-code')
  const [fallback, setFallback] = useState<HarnessId[]>(rule?.fallback ?? [])
  const [model, setModel] = useState(rule?.model ?? '')
  const [projectId, setProjectId] = useState<string | null>(rule ? rule.projectId : (defaultProjectId ?? null))
  const [keywords, setKeywords] = useState((rule?.match.keywords ?? []).join(', '))
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const [busy, setBusy] = useState(false)

  const toggleFallback = (h: HarnessId) => setFallback((f) => (f.includes(h) ? f.filter((x) => x !== h) : [...f, h]))
  const save = async () => {
    setBusy(true)
    const kw = keywords
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean)
    const res = await act('routing.saveRule', {
      ...(rule ? { id: rule.id } : {}),
      taskKind,
      harness,
      label: label.trim() || null,
      fallback: fallback.filter((f) => f !== harness),
      model: model.trim() || null,
      projectId,
      match: { ...(rule?.match ?? {}), keywords: kw.length ? kw : undefined },
      enabled,
      ...(rule ? {} : { source: 'user' as const })
    })
    setBusy(false)
    if (res) {
      toast.success(rule ? t('Rule saved') : t('Rule created'))
      onSaved?.(res)
      onClose()
    }
  }

  const isCustom = !(TASK_KINDS as readonly string[]).includes(taskKind)
  return (
    <Modal
      title={rule ? t('Edit rule') : t('New rule')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <div className="flex gap-3">
          <Field label={t('For what')}>
            <Select
              label={t('Task type')}
              value={isCustom ? '__custom' : taskKind}
              onChange={(v) => setTaskKind(v === '__custom' ? '' : v)}
              options={[...TASK_KINDS.map((k) => ({ value: k as string, label: t(TASK_KIND_LABELS[k]) })), { value: '__custom', label: t('Custom task type …') }]}
            />
          </Field>
          {isCustom && (
            <Field label={t('Task type')}>
              <input className={inputCls} value={taskKind} onChange={(e) => setTaskKind(e.target.value)} placeholder={t('e.g. images')} />
            </Field>
          )}
        </div>
        <Field label={t('Label')} hint={t('Appears in the reasoning, e.g. “Data on the MacBook”.')}>
          <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('optional')} />
        </Field>
        <Field label={t('Keywords')} hint={t('Comma-separated. Empty = applies to the whole task type.')}>
          <input className={inputCls} value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder={t('e.g. excel, numbers')} />
        </Field>
        <Field label={t('With what')}>
          <HarnessChoice value={harness} onChange={(v) => setHarness(v as HarnessId)} list={harnessList.data} allowUnavailable />
        </Field>
        <div className="flex gap-3">
          <Field label={t('Model')}>
            <input className={inputCls} value={model} onChange={(e) => setModel(e.target.value)} placeholder={t('Harness default')} />
          </Field>
        </div>
        <Field label={t('Fallback order')} hint={t('In the order you click them.')}>
          <div className="flex flex-wrap gap-1.5">
            {HARNESSES.filter((h) => h !== harness).map((h) => {
              const idx = fallback.indexOf(h)
              return (
                <button
                  key={h}
                  type="button"
                  onClick={() => toggleFallback(h)}
                  className={cx('flex h-[30px] items-center gap-1.5 rounded-full border pr-3 pl-1 text-xs font-medium', idx >= 0 ? 'border-ink bg-hover text-ink' : 'border-line2 bg-surface text-ink2 hover:bg-hover')}
                >
                  <HarnessLogo harness={h} size={20} />
                  {idx >= 0 ? `${idx + 1}. ` : ''}
                  {HARNESS_LABELS[h]}
                </button>
              )
            })}
          </div>
        </Field>
        <div className="flex items-end gap-3">
          <Field label={t('Scope')}>
            <Select
              label={t('Applies to')}
              value={projectId ?? ''}
              onChange={(v) => setProjectId(v || null)}
              options={[{ value: '', label: t('All projects') }, ...s.projects.map((p) => ({ value: p.id, label: t('Only {project}', { project: p.name }) }))]}
            />
          </Field>
          <label className="flex h-9 flex-none items-center gap-2 text-[13px]">
            <Switch checked={enabled} onChange={setEnabled} label={t('Rule active')} /> {t('Active', undefined, 'rule')}
          </label>
        </div>
      </div>
    </Modal>
  )
}
