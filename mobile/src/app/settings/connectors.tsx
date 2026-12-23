// The Mac's connectors (MCP servers): name, status, tools, on/off. Commands, URLs and environment variables stay on the Mac.
import type { ConnectorSummary } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Dot, Group, Toggle, Txt } from '@/components/ui'
import { t, tn } from '@/i18n'
import { useTheme } from '@/theme'

const statusText = (x: ConnectorSummary) =>
  x.status === 'ok'
    ? `${t('connected')} · ${tn(x.toolCount, '{count} tool', '{count} tools')}`
    : x.status === 'error'
      ? x.statusDetail
        ? t('Error: {detail}', { detail: x.statusDetail })
        : t('Error')
      : x.enabled
        ? t('Status unknown')
        : t('off')

const titleOf = (x: ConnectorSummary) => (x.account ? `${x.service || x.name} · ${x.account}` : x.name)

export default function ConnectorsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<ConnectorSummary[]>('connectors', (tp) => tp.call('hub.connectors.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const tp = d.conn?.transport

  return (
    <SettingsPage title="Connectors" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText={t('No connectors are set up on this Mac.')} onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {list.length ? (
        <Group>
          {list.map((x, i) => {
            const on = sw.value(x.id, x.enabled)
            return (
              <DetailRow
                key={x.id}
                first={i === 0}
                left={<Dot kind={!on ? 'off' : x.status === 'ok' ? 'run' : x.status === 'error' ? 'err' : 'wait'} />}
                title={titleOf(x)}
                meta={statusText(x)}
                right={tp ? <Toggle value={on} label={on ? t('Turn off {name}', { name: titleOf(x) }) : t('Turn on {name}', { name: titleOf(x) })} onChange={(v) => void sw.toggle(x.id, v, () => tp.call('hub.connectors.setEnabled', x.id, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        {t('You set up new connectors on the Mac. Connectors that are off are not available to new threads.')}
      </Txt>
    </SettingsPage>
  )
}
