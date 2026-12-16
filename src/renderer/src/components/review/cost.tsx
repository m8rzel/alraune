// Kosten-Anzeige je Thread/Projekt: nur gemeldete Werte, sonst „unbekannt“.
import type { ThreadCost } from '@shared/api/review'
import { cx } from '../../lib/format'

export function fmtTokens(n: number | null): string {
  if (n === null) return 'unbekannt'
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toLocaleString('de-DE', { maximumFractionDigits: n < 10_000 ? 1 : 0 })}k`
  return `${(n / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 2 })} Mio.`
}

export function fmtUsd(n: number | null): string {
  if (n === null) return 'unbekannt'
  return `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 })} $`
}

/** Kurzform für Listen: „0,42 $ · 3 Läufe“ bzw. „3 Läufe · Kosten unbekannt“. */
export function costShort(c: ThreadCost | undefined): string | null {
  if (!c || c.runs === 0) return null
  const runs = `${c.runs} ${c.runs === 1 ? 'Lauf' : 'Läufe'}`
  if (c.costUsd !== null) return `${fmtUsd(c.costUsd)} · ${runs}`
  if (c.inputTokens !== null || c.outputTokens !== null) return `${fmtTokens((c.inputTokens ?? 0) + (c.outputTokens ?? 0))} Token · ${runs}`
  return `${runs} · Kosten unbekannt`
}

export function costTitle(c: ThreadCost | undefined): string {
  if (!c) return 'Kosten unbekannt'
  return `Läufe: ${c.runs}\nToken rein: ${fmtTokens(c.inputTokens)}\nToken raus: ${fmtTokens(c.outputTokens)}\nListenpreis: ${fmtUsd(c.costUsd)}\nNur was die Harnesses melden – nichts geschätzt.`
}

/** Vier Kennzahlen nebeneinander (Thread-Menü, Zusammenfassung, Kontext-Tab). */
export function CostGrid({ cost, className }: { cost: ThreadCost | undefined; className?: string }) {
  const c = cost ?? { runs: 0, inputTokens: null, outputTokens: null, costUsd: null }
  const cells: [string, string][] = [
    ['Läufe', String(c.runs)],
    ['Token rein', fmtTokens(c.inputTokens)],
    ['Token raus', fmtTokens(c.outputTokens)],
    ['Listenpreis', fmtUsd(c.costUsd)]
  ]
  return (
    <div className={cx('grid grid-cols-4 gap-2', className)}>
      {cells.map(([k, v]) => (
        <div key={k} className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-raised2 px-2.5 py-1.5">
          <span className="text-[11px] text-muted">{k}</span>
          <span className={cx('truncate text-[13px] tabular-nums', v === 'unbekannt' ? 'text-faint' : 'font-medium text-ink')}>{v}</span>
        </div>
      ))}
    </div>
  )
}
