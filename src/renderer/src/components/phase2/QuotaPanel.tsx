// Kontingente je Harness in der Harness-Ansicht: Status, Füllstände (nur wenn die CLI sie meldet), letztes Limit,
// Zurücksetzung, Verbrauch dieser Woche aus eigenen Daten. Dazu Ollama (lokale Modelle für OpenCode).
import type { HarnessQuota, OllamaStatus } from '@shared/api/phase2'
import { HARNESS_LABELS } from '@shared/types'
import { useApi } from '../../lib/api'
import { cx, ld, relTime } from '../../lib/format'
import { HarnessLogo } from '../HarnessLogo'
import { HarnessTile } from '../ui'

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–')
const fmtTokens = (n: number | null) => (n === null ? null : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} Mio.` : n >= 1000 ? `${Math.round(n / 1000)} Tsd.` : String(n))

const STATUS: Record<HarnessQuota['status'], { label: string; bg: string; fg: string }> = {
  ok: { label: 'Frei', bg: ld('#E3F1EA', 'rgba(124,195,154,0.15)'), fg: ld('#2E6B4C', '#8FD0AB') },
  limited: { label: 'Im Limit', bg: ld('#FBE3E1', 'rgba(229,134,122,0.16)'), fg: ld('#A33A31', '#E5867A') },
  unknown: { label: 'Unbekannt', bg: 'var(--c-hover)', fg: 'var(--c-text2)' }
}

function Bar({ pct }: { pct: number }) {
  const color = pct >= 90 ? '#A33A31' : pct >= 70 ? '#B5611E' : '#2E7D57'
  return (
    <span className="relative h-[5px] w-[90px] flex-none overflow-hidden rounded-full bg-line">
      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(2, Math.min(100, pct))}%`, background: color }} />
    </span>
  )
}

function QuotaRow({ q, first }: { q: HarnessQuota; first: boolean }) {
  const st = STATUS[q.status]
  const usage = [
    `${q.week.runs} ${q.week.runs === 1 ? 'Lauf' : 'Läufe'}`,
    q.week.costUsd !== null ? `≈ ${q.week.costUsd.toFixed(2)} $ Listenpreis` : null,
    q.week.inputTokens !== null || q.week.outputTokens !== null ? `${fmtTokens(q.week.inputTokens ?? 0)} Token rein · ${fmtTokens(q.week.outputTokens ?? 0)} raus` : null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className={cx('flex items-start gap-3.5 px-4 py-3', !first && 'border-t border-[#F0EEEA]')}>
      <HarnessTile harness={q.harness} size={28} />
      <div className="flex w-[150px] flex-none flex-col gap-[3px]">
        <span className="text-[14px] font-medium">{HARNESS_LABELS[q.harness]}</span>
        <span className="truncate text-xs text-muted">{q.plan ?? 'Abo unbekannt'}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        {q.windows.length ? (
          q.windows.map((w) => (
            <span key={w.label} className="flex items-center gap-2">
              <span className="w-[86px] flex-none truncate text-muted" title={w.label}>
                {w.label}
              </span>
              {w.usedPercent !== null ? <Bar pct={w.usedPercent} /> : null}
              <span className="flex-none whitespace-nowrap text-ink2">{w.usedPercent !== null ? `${w.usedPercent} % genutzt` : 'Füllstand unbekannt'}</span>
              {w.resetsAt && <span className="min-w-0 truncate text-faint" title={`zurück ${fmtDate(w.resetsAt)}`}>· zurück {fmtDate(w.resetsAt)}</span>}
            </span>
          ))
        ) : (
          <span className="text-muted">Füllstand unbekannt – die CLI meldet keinen lesbaren Stand.</span>
        )}
        {q.source && (
          <span className="text-faint">
            Quelle: {q.source}
            {q.observedAt ? `, ${relTime(q.observedAt)}` : ''}
          </span>
        )}
        {q.lastLimit && (
          <span className="text-[#7A5B12]">
            Letztes Limit {relTime(q.lastLimit.at)}
            {q.lastLimit.resetsAt ? `, zurück ${fmtDate(q.lastLimit.resetsAt)}` : ''}: {q.lastLimit.message}
          </span>
        )}
        <span className="text-muted">Diese Woche: {usage}</span>
      </div>
      <span className="flex flex-none flex-col items-end gap-1">
        <span className="rounded-full px-[9px] py-[3px] text-xs font-medium" style={{ background: st.bg, color: st.fg }}>
          {st.label}
        </span>
        {q.limitedUntil && <span className="text-xs text-muted">bis {fmtDate(q.limitedUntil)}</span>}
      </span>
    </div>
  )
}

function OllamaRow({ o }: { o: OllamaStatus }) {
  const chip = o.running
    ? { label: 'Läuft', bg: ld('#E3F1EA', 'rgba(124,195,154,0.15)'), fg: ld('#2E6B4C', '#8FD0AB') }
    : o.installed
      ? { label: 'Gestoppt', bg: ld('#F6EBCF', 'rgba(224,182,92,0.16)'), fg: ld('#7A5B12', '#E0B65C') }
      : { label: 'Nicht installiert', bg: 'var(--c-hover)', fg: 'var(--c-text2)' }
  return (
    <div className="flex items-start gap-3.5 border-t border-[#F0EEEA] px-4 py-3">
      <HarnessLogo harness="ollama" size={28} />
      <div className="flex w-[150px] flex-none flex-col gap-[3px]">
        <span className="text-[14px] font-medium">Ollama</span>
        <span className="truncate text-xs text-muted">lokal, über OpenCode</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        <span className="text-[#33322F]">{o.detail}</span>
        {o.models.length > 0 && <span className="truncate text-faint">In OpenCode als: {o.models.map((m) => `ollama/${m}`).join(', ')}</span>}
        <span className="font-mono text-[11px] text-faint">{o.baseUrl}</span>
      </div>
      <span className="flex-none rounded-full px-[9px] py-[3px] text-xs font-medium" style={{ background: chip.bg, color: chip.fg }}>
        {chip.label}
      </span>
    </div>
  )
}

export function QuotaPanel() {
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const ollama = useApi('ollama.status', [], (e) => e.type === 'harness.updated')
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-baseline gap-2">
        <h2 className="m-0 text-[15px] font-medium">Kontingente</h2>
        <span className="text-[13px] text-muted">nur, was die CLIs selbst melden – nichts geschätzt</span>
      </div>
      <div className="flex flex-col rounded-[14px] border border-line">
        {quotas.missing && <span className="p-4 text-[13px] text-muted">Kontingente sind noch nicht verfügbar.</span>}
        {quotas.data?.map((q, i) => <QuotaRow key={q.harness} q={q} first={i === 0} />)}
        {ollama.data && <OllamaRow o={ollama.data} />}
      </div>
      <span className="text-xs leading-normal text-muted">
        Trifft ein Thread ein Limit, übernimmt die nächste verfügbare Harness aus der Ausweich-Reihenfolge mit einer Übergabe. Die Harness im Limit gilt bis zur Zurücksetzung als nicht verfügbar.
      </span>
    </section>
  )
}
