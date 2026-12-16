import { useState } from 'react'
import type { HarnessId, RoutingRule } from '@shared/types'
import { HARNESS_LABELS, TASK_KINDS, TASK_KIND_LABELS } from '@shared/types'
import { act, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { HarnessChoice, HarnessLogo } from './HarnessLogo'
import { Button, Field, inputCls, Modal, Switch } from './ui'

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
      toast.success(rule ? 'Regel gespeichert' : 'Regel angelegt')
      onSaved?.(res)
      onClose()
    }
  }

  const isCustom = !(TASK_KINDS as readonly string[]).includes(taskKind)
  return (
    <Modal
      title={rule ? 'Regel bearbeiten' : 'Neue Regel'}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 pt-2">
        <div className="flex gap-3">
          <Field label="Wofür">
            <select className={inputCls} value={isCustom ? '__custom' : taskKind} onChange={(e) => setTaskKind(e.target.value === '__custom' ? '' : e.target.value)}>
              {TASK_KINDS.map((k) => (
                <option key={k} value={k}>
                  {TASK_KIND_LABELS[k]}
                </option>
              ))}
              <option value="__custom">Eigene Aufgabenart …</option>
            </select>
          </Field>
          {isCustom && (
            <Field label="Aufgabenart">
              <input className={inputCls} value={taskKind} onChange={(e) => setTaskKind(e.target.value)} placeholder="z. B. bilder" />
            </Field>
          )}
        </div>
        <Field label="Bezeichnung" hint="Erscheint in der Begründung, z. B. „Daten auf dem MacBook“.">
          <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="optional" />
        </Field>
        <Field label="Stichwörter" hint="Kommagetrennt. Leer = gilt für die ganze Aufgabenart.">
          <input className={inputCls} value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="z. B. excel, zahlen" />
        </Field>
        <Field label="Womit">
          <HarnessChoice value={harness} onChange={(v) => setHarness(v as HarnessId)} list={harnessList.data} allowUnavailable />
        </Field>
        <div className="flex gap-3">
          <Field label="Modell">
            <input className={inputCls} value={model} onChange={(e) => setModel(e.target.value)} placeholder="Standard der Harness" />
          </Field>
        </div>
        <Field label="Ausweich-Reihenfolge" hint="In der Reihenfolge des Anklickens.">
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
          <Field label="Gültigkeit">
            <select className={inputCls} value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value || null)}>
              <option value="">Alle Projekte</option>
              {s.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Nur {p.name}
                </option>
              ))}
            </select>
          </Field>
          <label className="flex h-9 flex-none items-center gap-2 text-[13px]">
            <Switch checked={enabled} onChange={setEnabled} label="Regel aktiv" /> Aktiv
          </label>
        </div>
      </div>
    </Modal>
  )
}
