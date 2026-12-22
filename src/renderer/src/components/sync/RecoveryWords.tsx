// 24 recovery words: grid for writing down and a check at three random positions.
// Used by the own key (SyncSettings) and by an organization's emergency access (share/OrgSettings).
import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { checkWordInput } from '@shared/recovery-words'
import { cx } from '../../lib/format'
import { Button, Spinner, inputCls, textareaCls } from '../ui'
import { t } from '@shared/i18n'

/** Three random positions to ask for */
export function pickCheck(count = 24): number[] {
  const all = Array.from({ length: count }, (_, i) => i)
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[all[i], all[j]] = [all[j], all[i]]
  }
  return all.slice(0, 3).sort((a, b) => a - b)
}

export function WordGrid({ words }: { words: string[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-line2 bg-surface p-3 @[520px]:grid-cols-3" aria-label={t('Recovery words')}>
      {words.map((w, i) => (
        <span key={i} className="flex gap-2 py-0.5 font-mono text-[13px]">
          <span className="w-5 text-right text-faint">{i + 1}</span>
          {w}
        </span>
      ))}
    </div>
  )
}

/** Check at three positions; onConfirm returns true on success */
export function WordCheck({ onConfirm, onBack, prompt }: { onConfirm: (check: Record<number, string>) => Promise<boolean>; onBack: () => void; prompt?: string }) {
  const check = useMemo(() => pickCheck(), [])
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        await onConfirm(Object.fromEntries(check.map((i) => [i, answers[i] ?? ''])))
        setBusy(false)
      }}
    >
      <span className="text-[13.5px] text-text2">{prompt ?? t('To check: which words are at these positions?')}</span>
      <div className="flex flex-wrap gap-2">
        {check.map((i) => (
          <label key={i} className="flex items-center gap-2 text-[13px]">
            <span className="w-6 text-right text-muted">{i + 1}.</span>
            <input className={cx(inputCls, 'w-[150px] font-mono')} value={answers[i] ?? ''} onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })} spellCheck={false} autoComplete="off" />
          </label>
        ))}
      </div>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || check.some((i) => !answers[i]?.trim())}>
          {busy ? <Spinner /> : <Check size={14} />} {t('Confirm')}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          {t('Show words again')}
        </Button>
      </div>
    </form>
  )
}

/**
 * Input of the 24 words with typing help: counts along, marks words that are not in the list and suggests
 * similar ones (a click replaces). onChange returns the text; it's complete when `wordsReady(text)` holds.
 */
export function WordsInput({ value, onChange, autoFocus, label }: { value: string; onChange: (text: string) => void; autoFocus?: boolean; label?: string }) {
  const { words, issues } = useMemo(() => checkWordInput(value), [value])
  const replace = (index: number, word: string) => {
    const next = [...words]
    next[index] = word
    onChange(next.join(' '))
  }
  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        className={cx(textareaCls, 'h-[96px] font-mono text-[13px]')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t('The 24 words, separated by spaces (numbers may be pasted along)')}
        aria-label={label ?? t('Recovery words')}
        spellCheck={false}
        autoComplete="off"
        autoFocus={autoFocus}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
        <span className={cx(words.length === 24 && issues.length === 0 ? 'text-ok' : words.length > 24 ? 'text-danger' : 'text-muted')}>{t('{count} of 24 words', { count: words.length })}</span>
        {issues.length === 0 && words.length === 24 && <span className="text-ok">{t('all words known')}</span>}
      </div>
      {issues.length > 0 && (
        <ul className="flex flex-col gap-1 text-[12.5px]" aria-label={t('Unknown words')}>
          {issues.slice(0, 6).map((i) => (
            <li key={i.index} className="flex flex-wrap items-center gap-1.5">
              <span className="text-danger">
                {t('Word {n} “{word}” is not in the list', { n: i.index + 1, word: i.word })}
              </span>
              {i.suggestions.length > 0 && <span className="text-muted">{t('– did you mean:')}</span>}
              {i.suggestions.map((sug) => (
                <button key={sug} type="button" className="rounded-md border border-line2 px-1.5 py-0.5 font-mono text-[12px] hover:bg-hover" onClick={() => replace(i.index, sug)}>
                  {sug}
                </button>
              ))}
            </li>
          ))}
          {issues.length > 6 && <li className="text-muted">{t('… and {count} more', { count: issues.length - 6 })}</li>}
        </ul>
      )}
    </div>
  )
}

/** 24 known words entered (the checksum is only checked by the main process) */
export function wordsReady(text: string): boolean {
  const { words, issues } = checkWordInput(text)
  return words.length === 24 && issues.length === 0
}

/** Cleaned text for submitting (without numbers, single spaces) */
export function cleanWords(text: string): string {
  return checkWordInput(text).words.join(' ')
}
