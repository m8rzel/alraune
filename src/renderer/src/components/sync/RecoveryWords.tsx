// 24 Wiederherstellungs-Wörter: Raster zum Aufschreiben und Kontrolle an drei zufälligen Stellen.
// Genutzt vom eigenen Schlüssel (SyncSettings) und vom Notfall-Zugang einer Organisation (share/OrgSettings).
import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { cx } from '../../lib/format'
import { Button, Spinner, inputCls } from '../ui'

/** Drei zufällige Stellen zum Abfragen */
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
    <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-xl border border-line2 bg-surface p-3 @[520px]:grid-cols-3" aria-label="Wiederherstellungs-Wörter">
      {words.map((w, i) => (
        <span key={i} className="flex gap-2 py-0.5 font-mono text-[13px]">
          <span className="w-5 text-right text-faint">{i + 1}</span>
          {w}
        </span>
      ))}
    </div>
  )
}

/** Abfrage an drei Stellen; onConfirm liefert true bei Erfolg */
export function WordCheck({ onConfirm, onBack }: { onConfirm: (check: Record<number, string>) => Promise<boolean>; onBack: () => void }) {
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
      <span className="text-[13.5px] text-text2">Zur Kontrolle: Welche Wörter stehen an diesen Stellen?</span>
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
          {busy ? <Spinner /> : <Check size={14} />} Bestätigen
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          Wörter noch einmal zeigen
        </Button>
      </div>
    </form>
  )
}
