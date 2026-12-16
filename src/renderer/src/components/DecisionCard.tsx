import { useState } from 'react'
import { ShieldQuestion } from 'lucide-react'
import type { Decision } from '@shared/types'
import { run } from '../lib/api'
import { cx } from '../lib/format'

/** Entscheidungs-Karte mit Optionen als Knöpfe; Empfehlung ist markiert. */
export function DecisionCard({ decision, compact, onAnswered }: { decision: Decision; compact?: boolean; onAnswered?: () => void }) {
  const [sending, setSending] = useState<string | null>(null)
  const [free, setFree] = useState<string | null>(null)
  const open = decision.status === 'open'
  const answer = async (a: string) => {
    setSending(a)
    await run('decisions.answer', decision.id, a)
    setSending(null)
    onAnswered?.()
  }
  const chosen = decision.options.find((o) => o.id === decision.answer)

  if (compact) {
    return (
      <div className="flex flex-wrap gap-1.5">
        {decision.options.map((o) => (
          <button
            key={o.id}
            disabled={!open || !!sending}
            onClick={(e) => {
              e.stopPropagation()
              void answer(o.id)
            }}
            title={o.description}
            className={cx(
              'h-[30px] rounded-lg border bg-white px-2.5 text-xs font-medium transition-colors hover:bg-[#F7F6F3] disabled:opacity-50',
              o.recommended ? 'border-ink text-ink' : 'border-[#E3E1DB] text-[#4A4945]'
            )}
          >
            {o.label}
            {o.recommended ? ' · empfohlen' : ''}
          </button>
        ))}
      </div>
    )
  }

  return (
    <div className={cx('flex flex-col gap-2.5 rounded-[14px] border p-3.5', decision.kind === 'permission' ? 'border-[#E6D3A8] bg-[#FFFBF0]' : 'border-[#E3E1DB] bg-white', !open && 'opacity-75')}>
      <div className="flex items-start gap-2 text-[14px] font-medium">
        {decision.kind === 'permission' && <ShieldQuestion size={16} className="mt-0.5 flex-none text-[#7A5B12]" />}
        <span className="flex-1">
          {decision.kind === 'permission' && <span className="mr-1 text-[#7A5B12]">Rechte-Anfrage:</span>}
          {decision.question}
        </span>
        {!open && <span className="flex-none text-xs font-normal text-muted">{decision.status === 'cancelled' ? 'Abgebrochen' : 'Beantwortet'}</span>}
      </div>
      {decision.recommendation && open && <span className="text-[13px] leading-normal text-muted">{decision.recommendation}</span>}
      {open ? (
        <>
          {decision.options.map((o) => (
            <button
              key={o.id}
              disabled={!!sending}
              onClick={() => answer(o.id)}
              className={cx(
                'flex flex-col gap-0.5 rounded-[10px] border bg-white px-3 py-2.5 text-left text-[14px] transition-colors hover:bg-[#FCFBF9] disabled:opacity-60',
                o.recommended ? 'border-ink' : 'border-[#E3E1DB] hover:border-[#C9C7C1]'
              )}
            >
              <span className="flex w-full items-center">
                <b className="font-medium">{o.label}</b>
                {o.recommended && <span className="ml-auto text-[11px] text-muted">Empfohlen</span>}
                {sending === o.id && <span className="ml-auto text-[11px] text-muted">Sende …</span>}
              </span>
              {o.description && <span className="text-[13px] text-muted">{o.description}</span>}
            </button>
          ))}
          {free === null ? (
            <button className="self-start text-xs text-muted underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => setFree('')}>
              Eigene Antwort
            </button>
          ) : (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (free.trim()) void answer(free.trim())
              }}
            >
              <input autoFocus className="h-8 flex-1 rounded-lg border border-[#E3E1DB] px-2.5 text-[13px] outline-none focus:border-[#C9C7C1]" value={free} onChange={(e) => setFree(e.target.value)} placeholder="Antwort in eigenen Worten" />
              <button className="h-8 rounded-lg bg-ink px-3 text-xs font-medium text-white">Antworten</button>
            </form>
          )}
        </>
      ) : decision.status === 'cancelled' ? (
        <span className="text-[13px] text-muted">Ohne Antwort geschlossen – der Lauf, der darauf wartete, ist beendet.</span>
      ) : (
        <span className="text-[13px] text-[#4A4945]">
          Antwort: <b className="font-medium">{chosen?.label ?? decision.answer ?? '–'}</b>
        </span>
      )}
    </div>
  )
}
