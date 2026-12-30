// Quotas per harness in the harness view: status, fill levels (only if the CLI reports them), last limit,
// reset, usage this week from our own data. Plus Ollama (local models for OpenCode).
import type { HarnessQuota, OllamaStatus } from '@shared/api/phase2'
import { HARNESS_LABELS } from '@shared/types'
import { useApi } from '../../lib/api'
import { cx, relTime } from '../../lib/format'
import { HarnessLogo } from '../HarnessLogo'
import { HarnessTile } from '../ui'
import { localeTag, t, tn } from '@shared/i18n'

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString(localeTag(), { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–')
const resetNote = (iso: string) => (Date.parse(iso) <= Date.now() ? t('reset ({at})', { at: fmtDate(iso) }) : t('back {date}', { date: fmtDate(iso) }))
const fmtTokens = (n: number | null) =>
  n === null ? null : n >= 1_000_000 ? t('{n}M', { n: (n / 1_000_000).toLocaleString(localeTag(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : n >= 1000 ? t('{n}K', { n: Math.round(n / 1000) }) : String(n)

// label: English source, translated where shown
const STATUS: Record<HarnessQuota['status'], { label: string; bg: string; fg: string }> = {
  ok: { label: 'Available', bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' },
  limited: { label: 'At the limit', bg: 'var(--c-danger-bg2)', fg: 'var(--c-danger)' },
  unknown: { label: 'Unknown', bg: 'var(--c-hover)', fg: 'var(--c-text2)' }
}

function Bar({ pct }: { pct: number }) {
  const color = pct >= 90 ? 'var(--c-err)' : pct >= 70 ? 'var(--c-wait)' : 'var(--c-run)'
  return (
    <span className="relative h-[5px] w-[90px] flex-none overflow-hidden rounded-full bg-line">
      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(2, Math.min(100, pct))}%`, background: color }} />
    </span>
  )
}

function QuotaRow({ q, first, account }: { q: HarnessQuota; first: boolean; account?: string }) {
  const st = STATUS[q.status]
  const usage = [
    tn(q.week.runs, '{count} run', '{count} runs'),
    q.week.costUsd !== null ? t('≈ ${cost} list price', { cost: q.week.costUsd.toLocaleString(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) : null,
    q.week.inputTokens !== null || q.week.outputTokens !== null ? t('{input} tokens in · {output} out', { input: fmtTokens(q.week.inputTokens ?? 0), output: fmtTokens(q.week.outputTokens ?? 0) }) : null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className={cx('flex items-start gap-3.5 px-4 py-3', !first && 'border-t border-[#F0EEEA]')}>
      <HarnessTile harness={q.harness} size={28} />
      <div className="flex w-[150px] flex-none flex-col gap-[3px]">
        <span className="text-[14px] font-medium">{HARNESS_LABELS[q.harness]}</span>
        {account && <span className="truncate text-[13px]" title={account}>{account}</span>}
        <span className="truncate text-xs text-muted">{q.plan ?? t('Plan unknown')}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        {q.windows.length ? (
          q.windows.map((w) => (
            <span key={w.label} className="flex items-center gap-2">
              <span className="w-[86px] flex-none truncate text-muted" title={w.label}>
                {w.label}
              </span>
              {w.usedPercent !== null ? <Bar pct={w.usedPercent} /> : null}
              <span className="flex-none whitespace-nowrap text-ink2">{w.usedPercent !== null ? t('{pct} % used', { pct: w.usedPercent }) : t('Usage level unknown')}</span>
              {w.resetsAt && <span className="min-w-0 truncate text-faint" title={resetNote(w.resetsAt)}>
                  · {resetNote(w.resetsAt)}
                </span>}
            </span>
          ))
        ) : (
          <span className="text-muted">{t('Usage level unknown – the CLI reports no readable status.')}</span>
        )}
        {q.source && (
          <span className="text-faint">
            {t('Source: {source}', { source: q.source })}
            {q.observedAt ? `, ${relTime(q.observedAt)}` : ''}
          </span>
        )}
        {q.lastLimit && (
          <span className="text-[#7A5B12]">
            {q.lastLimit.resetsAt
              ? t('Last limit {time}, back {date}: {message}', { time: relTime(q.lastLimit.at), date: fmtDate(q.lastLimit.resetsAt), message: q.lastLimit.message })
              : t('Last limit {time}: {message}', { time: relTime(q.lastLimit.at), message: q.lastLimit.message })}
          </span>
        )}
        <span className="text-muted">{t('This week: {usage}', { usage })}</span>
      </div>
      <span className="flex flex-none flex-col items-end gap-1">
        <span className="rounded-full px-[9px] py-[3px] text-xs font-medium" style={{ background: st.bg, color: st.fg }}>
          {t(st.label)}
        </span>
        {q.limitedUntil && <span className="text-xs text-muted">{t('until {date}', { date: fmtDate(q.limitedUntil) })}</span>}
      </span>
    </div>
  )
}

function OllamaRow({ o }: { o: OllamaStatus }) {
  const chip = o.running
    ? { label: t('Running'), bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' }
    : o.installed
      ? { label: t('Stopped'), bg: 'var(--c-warn-bg2)', fg: 'var(--c-warn)' }
      : { label: t('Not installed'), bg: 'var(--c-hover)', fg: 'var(--c-text2)' }
  return (
    <div className="flex items-start gap-3.5 border-t border-[#F0EEEA] px-4 py-3">
      <HarnessLogo harness="ollama" size={28} />
      <div className="flex w-[150px] flex-none flex-col gap-[3px]">
        <span className="text-[14px] font-medium">Ollama</span>
        <span className="truncate text-xs text-muted">{t('local, via OpenCode')}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-xs">
        <span className="text-[#33322F]">{o.detail}</span>
        {o.models.length > 0 && <span className="truncate text-faint">{t('In OpenCode as: {models}', { models: o.models.map((m) => `ollama/${m}`).join(', ') })}</span>}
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
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const ollama = useApi('ollama.status', [], (e) => e.type === 'harness.updated')
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-baseline gap-2">
        <h2 className="m-0 text-[15px] font-medium">{t('Quotas')}</h2>
        <span className="text-[13px] text-muted">{t('only what the CLIs report themselves – nothing estimated')}</span>
      </div>
      <div className="flex flex-col rounded-[14px] border border-line">
        {quotas.missing && <span className="p-4 text-[13px] text-muted">{t('Quotas are not available yet.')}</span>}
        {quotas.data?.flatMap((q, i) =>
          q.accounts
            ? q.accounts.map((a, k) => <QuotaRow key={`${q.harness}-${a.accountId}`} q={a} first={i + k === 0} account={harness.data?.find((h) => h.id === q.harness)?.accounts?.find((x) => x.id === a.accountId)?.label} />)
            : [<QuotaRow key={q.harness} q={q} first={i === 0} />]
        )}
        {ollama.data && <OllamaRow o={ollama.data} />}
      </div>
      <span className="text-xs leading-normal text-muted">
        {t('When a thread hits a limit, the next available harness from the fallback order takes over with a handover. The harness at the limit counts as unavailable until it resets.')}
      </span>
    </section>
  )
}
