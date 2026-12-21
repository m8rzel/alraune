// Harness, Modell und Aufwand zusammen wählen – Koordinator (Projekt, globaler Standard) und neuer Thread.
// Wählbar ist jede installierte Harness; nicht angemeldete zeigen den Login-Befehl, Einschränkungen stehen als Hinweis.
import { EFFORT_LABELS, HARNESS_EFFORTS } from '@shared/api/phase2'
import { t } from '@shared/i18n'
import type { HarnessId } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { useApi } from '../lib/api'
import { cx } from '../lib/format'
import { Select } from './controls'
import { BrandSvg, HarnessChoice, modelBrand } from './HarnessLogo'
import { inputCls } from './ui'

export interface HarnessModelEffortValue {
  /** '' = nicht festgelegt (Koordinator im Projekt: globaler Standard; Thread: Router entscheidet). */
  harness: HarnessId | ''
  model: string
  effort: string
}

export function HarnessModelEffortFields({
  value,
  onChange,
  inheritLabel,
  strict = true
}: {
  value: HarnessModelEffortValue
  onChange: (v: HarnessModelEffortValue) => void
  inheritLabel?: string
  /** true: nicht angemeldete Harnesses sperren (Koordinator). false: wählbar, der Aufrufer zeigt die Login-Karte. */
  strict?: boolean
}) {
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const h = value.harness || null
  const info = h ? harness.data?.find((x) => x.id === h) : undefined
  const pick = h ? harnessPickability(h, info) : null
  const models = h ? [...new Set([...(info?.models ?? []), ...(value.model ? [value.model] : [])])] : []
  const efforts = h ? HARNESS_EFFORTS[h] : []
  return (
    <div className="flex flex-col gap-2.5">
      <HarnessChoice value={value.harness} onChange={(v) => onChange({ harness: v as HarnessId | '', model: '', effort: '' })} list={harness.data} autoLabel={inheritLabel} strict={strict} />
      {pick && (pick.reason || pick.warning) && (
        <div className={cx('text-xs leading-snug', pick.pickable ? 'text-muted' : 'text-[#A33A31]')}>
          {pick.reason ? `${pick.reason}. ${pick.hint ?? ''}` : pick.warning}
        </div>
      )}
      {h && (
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <Select
              label={t('Model')}
              value={models.includes(value.model) ? value.model : ''}
              onChange={(m) => onChange({ ...value, model: m })}
              options={[{ value: '', label: t('CLI default') }, ...models.map((m) => ({ value: m, label: m, icon: modelBrand(m, h) ? <BrandSvg id={modelBrand(m, h)!} size={13} /> : undefined }))]}
            />
          </div>
          <div className="w-[170px] flex-none">
            <input aria-label={t('Other model')} className={cx(inputCls, 'font-mono text-xs')} placeholder={t('custom model')} value={models.includes(value.model) ? '' : value.model} onChange={(e) => onChange({ ...value, model: e.target.value })} />
          </div>
        </div>
      )}
      {h &&
        (efforts.length ? (
          <div className="flex rounded-lg bg-hover p-0.5">
            {['', ...efforts].map((e) => (
              <button
                key={e || 'default'}
                type="button"
                aria-pressed={value.effort === e}
                onClick={() => onChange({ ...value, effort: e })}
                className={cx('h-[26px] flex-1 rounded-md text-xs', value.effort === e ? 'bg-surface font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-muted hover:text-ink')}
              >
                {e ? (EFFORT_LABELS[e] ? t(EFFORT_LABELS[e]) : e) : t('Default')}
              </button>
            ))}
          </div>
        ) : (
          <div className="text-xs text-faint">{t('This harness has no effort option.')}</div>
        ))}
    </div>
  )
}
