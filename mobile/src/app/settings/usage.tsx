// Nutzung und Kontingente je Harness: Fenster mit Balken und Rücksetzzeit, Status „begrenzt bis …“, Plan, Woche.
import { View } from 'react-native'
import type { HarnessQuota } from '@/api/contract'
import { DataState, MacSwitch, SettingsPage, clockText, untilText, useSelectedMacData } from '@/components/SettingsPage'
import { Button, Card, HarnessBadge, Tag, Txt } from '@/components/ui'
import { harnessMeta, plural } from '@/lib/format'
import { fonts, useTheme } from '@/theme'

const tokens = (n: number | null) => (n === null ? null : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} Mio.` : n >= 1000 ? `${Math.round(n / 1000)} Tsd.` : String(n))

function QuotaBar({ percent }: { percent: number | null }) {
  const { c } = useTheme()
  const p = percent === null ? 0 : Math.max(0, Math.min(100, percent))
  const color = p >= 100 ? c.danger : p >= 80 ? c.wait : c.accent
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: c.raised2, overflow: 'hidden' }}>
      <View style={{ width: `${p}%`, height: '100%', borderRadius: 4, backgroundColor: color }} />
    </View>
  )
}

function QuotaCard({ q }: { q: HarnessQuota }) {
  const { c } = useTheme()
  const limited = q.status === 'limited'
  const w = q.week
  const weekParts = [
    plural(w.runs, 'Lauf', 'Läufe'),
    w.costUsd !== null ? `${w.costUsd.toLocaleString('de-DE', { style: 'currency', currency: 'USD' })}` : null,
    w.inputTokens !== null ? `${tokens(w.inputTokens)} Token rein` : null,
    w.outputTokens !== null ? `${tokens(w.outputTokens)} raus` : null,
  ].filter(Boolean)
  return (
    <Card tone={limited ? 'warn' : 'default'} style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <HarnessBadge harness={q.harness} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt weight="semibold" lines={1}>
            {harnessMeta(q.harness).label}
          </Txt>
          <Txt size={12.5} color={c.muted} lines={1}>
            {q.plan ? `Plan ${q.plan}` : 'Plan unbekannt'}
          </Txt>
        </View>
        {limited ? <Tag variant="danger" dot>begrenzt</Tag> : q.status === 'ok' ? <Tag variant="ok">frei</Tag> : <Tag>unbekannt</Tag>}
      </View>

      {limited ? (
        <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 10, backgroundColor: c.dangerBg }} accessibilityRole="alert">
          <Txt size={13.5} weight="semibold" color={c.danger}>
            {q.limitedUntil ? `Begrenzt bis ${clockText(q.limitedUntil)} (${untilText(q.limitedUntil)})` : 'Begrenzt – Ende unbekannt'}
          </Txt>
        </View>
      ) : null}

      {q.windows.length ? (
        q.windows.map((win) => {
          const reset = untilText(win.resetsAt)
          return (
            <View key={win.label} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
                <Txt size={13.5} weight="medium" style={{ flex: 1 }}>
                  {win.label}
                </Txt>
                <Txt size={13} color={c.ink} style={{ fontFamily: fonts.mono }}>
                  {win.usedPercent !== null ? `${Math.round(win.usedPercent)} %` : '–'}
                </Txt>
              </View>
              <QuotaBar percent={win.usedPercent} />
              {reset ? (
                <Txt size={12} color={c.muted}>
                  {`setzt zurück ${reset}`}
                </Txt>
              ) : null}
            </View>
          )
        })
      ) : (
        <Txt size={13} color={c.muted}>
          Keine Fenster gemeldet.
        </Txt>
      )}

      <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: 10 }}>
        <Txt size={12.5} color={c.muted}>
          {`Diese Woche: ${weekParts.join(' · ')}`}
        </Txt>
      </View>
    </Card>
  )
}

export default function UsageScreen() {
  const d = useSelectedMacData<HarnessQuota[]>('quota', (t) => t.call('quota.list'), (e) => e.type === 'harness.updated')
  const list = d.data ?? []
  // Begrenzte zuerst
  const sorted = [...list].sort((a, b) => Number(b.status === 'limited') - Number(a.status === 'limited'))

  return (
    <SettingsPage title="Nutzung und Kontingente" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText="Keine Kontingente gemeldet." onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {sorted.map((q) => (
        <QuotaCard key={q.harness} q={q} />
      ))}
      {list.length ? <Button title="Neu laden" variant="ghost" onPress={() => void d.reload()} /> : null}
    </SettingsPage>
  )
}
