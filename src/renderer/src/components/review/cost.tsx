// Kosten-Anzeige je Thread/Projekt: nur gemeldete Werte, sonst „unbekannt“.
import type { ThreadCost } from '@shared/api/review'
import { cx } from '../../lib/format'
import { localeTag, t, tn } from '@shared/i18n'

export function fmtTokens(n: number | null): string {
  if (n === null) return t('unknown')
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toLocaleString(localeTag(), { maximumFractionDigits: n < 10_000 ? 1 : 0 })}k`
  return t('{n}M', { n: (n / 1_000_000).toLocaleString(localeTag(), { maximumFractionDigits: 2 }) })
}

export function fmtUsd(n: number | null): string {
  if (n === null) return t('unknown')
  return t('${n}', { n: n.toLocaleString(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 }) })
}

/** Kurzform für Listen: „0,42 $ · 3 Läufe“ bzw. „3 Läufe · Kosten unbekannt“. */
export function costShort(c: ThreadCost | undefined): string | null {
  if (!c || c.runs === 0) return null
  const runs = tn(c.runs, '{count} run', '{count} runs')
  if (c.costUsd !== null) return `${fmtUsd(c.costUsd)} · ${runs}`
  if (c.inputTokens !== null || c.outputTokens !== null) return t('{tokens} tokens · {runs}', { tokens: fmtTokens((c.inputTokens ?? 0) + (c.outputTokens ?? 0)), runs })
  return t('{runs} · cost unknown', { runs })
}

export function costTitle(c: ThreadCost | undefined): string {
  if (!c) return t('Cost unknown')
  return t('Runs: {runs}\nTokens in: {input}\nTokens out: {output}\nList price: {price}\nOnly what the harnesses report – nothing estimated.', { runs: c.runs, input: fmtTokens(c.inputTokens), output: fmtTokens(c.outputTokens), price: fmtUsd(c.costUsd) })
}

/** Vier Kennzahlen nebeneinander (Thread-Menü, Zusammenfassung, Kontext-Tab). */
export function CostGrid({ cost, className }: { cost: ThreadCost | undefined; className?: string }) {
  const c = cost ?? { runs: 0, inputTokens: null, outputTokens: null, costUsd: null }
  const cells: [string, string][] = [
    [t('Runs'), String(c.runs)],
    [t('Tokens in'), fmtTokens(c.inputTokens)],
    [t('Tokens out'), fmtTokens(c.outputTokens)],
    [t('List price'), fmtUsd(c.costUsd)]
  ]
  return (
    <div className={cx('grid grid-cols-4 gap-2', className)}>
      {cells.map(([k, v]) => (
        <div key={k} className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-raised2 px-2.5 py-1.5">
          <span className="text-[11px] text-muted">{k}</span>
          <span className={cx('truncate text-[13px] tabular-nums', v === t('unknown') ? 'text-faint' : 'font-medium text-ink')}>{v}</span>
        </div>
      ))}
    </div>
  )
}
