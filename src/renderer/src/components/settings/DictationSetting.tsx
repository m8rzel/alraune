// Settings → General → Dictation: which speech recognition writes along, download of the local model and own words.
import { useEffect, useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import type { DictationEngine, DictationModelStatus } from '@shared/api/dictation'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { Radio, RadioGroup } from '../controls'
import { Button } from '../ui'

const options = (): [DictationEngine, string, string][] => [
  ['local', t('{product} model (recommended)', { product: PRODUCT_NAME }), t('Understands mixed speech such as German with English technical terms and recognizes the language itself. Downloaded once (about 490 MB), then works offline.')],
  ['system', t('macOS speech recognition'), t('Expects only the language of the app. English terms in a German sentence are often misheard.')]
]

export function DictationSetting() {
  const s = useApi('dictation.settings', [])
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const engine = s.data?.engine ?? 'system'
  const model: DictationModelStatus = s.data?.model ?? { state: 'missing' }
  const downloading = model.state === 'downloading'
  const reload = s.reload
  useEffect(() => {
    if (!downloading) return
    const timer = setInterval(reload, 1000)
    return () => clearInterval(timer)
  }, [downloading, reload])
  const run = async (job: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(true)
    await job()
    s.reload()
    setBusy(false)
  }
  const saveTerms = async (): Promise<void> => {
    if (draft === null) return
    if (draft !== (s.data?.terms ?? '')) await act('dictation.setTerms', draft)
    s.reload()
  }
  const pct = downloading ? Math.round(model.progress * 100) : 0
  return (
    <div className="flex max-w-[520px] flex-col gap-3" data-testid="dictation-setting">
      <RadioGroup label={t('Speech recognition')} className="flex flex-col gap-2">
        {options().map(([id, label, hint]) => (
          <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
            <Radio checked={engine === id} onSelect={() => engine !== id && void run(() => act('dictation.setEngine', id))} label={label} className="mt-0.5" />
            <span className="flex min-w-0 flex-col">
              <span>{label}</span>
              <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
      {(engine === 'local' || model.state === 'ready' || downloading) && (
        <div className="ml-6 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug" data-testid="dictation-model-status">
          <span aria-live="polite">
            {model.state === 'ready' && t('The model is ready. Your voice stays on this Mac.')}
            {model.state === 'missing' && t('The model is not downloaded yet. Until then macOS speech recognition is used.')}
            {downloading && (pct >= 100 ? t('Checking and unpacking the model …') : t('Downloading the model … {pct} %', { pct }))}
            {model.state === 'error' && (
              <>
                <span className="font-medium">{t('Download failed:')}</span> {model.error}
              </>
            )}
          </span>
          {downloading && (
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-line-soft">
              <span className="block h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
            </span>
          )}
          <span className="flex gap-2">
            {(model.state === 'missing' || model.state === 'error') && (
              <Button size="sm" onClick={() => void run(() => act('dictation.installModel'))}>
                {model.state === 'error' ? t('Download again') : t('Download now')}
              </Button>
            )}
            {(model.state === 'ready' || downloading) && (
              <Button size="sm" variant="ghost" onClick={() => void run(() => act('dictation.removeModel'))}>
                {downloading ? t('Cancel') : t('Delete model')}
              </Button>
            )}
          </span>
          <span className="text-[12px] text-muted">{t('Speech model: {name}', { name: 'NVIDIA Parakeet TDT 0.6B v3 (CC BY 4.0)' })}</span>
        </div>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-[13.5px]">{t('Your own words')}</span>
        <span className="text-[12.5px] leading-snug text-muted">{t('Names and terms you often say, separated by commas. Common technical terms and your project names are already included.')}</span>
        <textarea
          rows={2}
          className="mt-1 w-full resize-y rounded-[9px] border border-line3 bg-surface px-3 py-2 text-[13.5px]"
          value={draft ?? s.data?.terms ?? ''}
          maxLength={4000}
          placeholder={t('For example: Kubernetes, Spacelane')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void saveTerms()}
        />
      </label>
    </div>
  )
}
