// Connectors (MCP-Server) des Macs: Name, Status, Werkzeuge, an/aus. Befehle, URLs und Umgebungsvariablen bleiben am Mac.
import type { ConnectorSummary } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Dot, Group, Toggle, Txt } from '@/components/ui'
import { plural } from '@/lib/format'
import { useTheme } from '@/theme'

const statusText = (x: ConnectorSummary) =>
  x.status === 'ok' ? `verbunden · ${plural(x.toolCount, 'Werkzeug', 'Werkzeuge')}` : x.status === 'error' ? `Fehler${x.statusDetail ? `: ${x.statusDetail}` : ''}` : x.enabled ? 'Status unbekannt' : 'aus'

export default function ConnectorsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<ConnectorSummary[]>('connectors', (t) => t.call('hub.connectors.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const t = d.conn?.transport

  return (
    <SettingsPage title="Connectors" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText="Auf diesem Mac sind keine Connectors eingerichtet." onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {list.length ? (
        <Group>
          {list.map((x, i) => {
            const on = sw.value(x.id, x.enabled)
            return (
              <DetailRow
                key={x.id}
                first={i === 0}
                left={<Dot kind={!on ? 'off' : x.status === 'ok' ? 'run' : x.status === 'error' ? 'err' : 'wait'} />}
                title={x.name}
                meta={statusText(x)}
                right={t ? <Toggle value={on} label={`${x.name} ${on ? 'ausschalten' : 'einschalten'}`} onChange={(v) => void sw.toggle(x.id, v, () => t.call('hub.connectors.setEnabled', x.id, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        Neue Connectors richtest du am Mac ein. Ausgeschaltete Connectors stehen neuen Threads nicht zur Verfügung.
      </Txt>
    </SettingsPage>
  )
}
