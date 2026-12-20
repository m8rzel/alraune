// Plugins des Macs: Name, Marktplatz, Version, Beschreibung, Warnungen, an/aus.
import type { PluginView } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Tag, Toggle, Txt } from '@/components/ui'
import { useTheme } from '@/theme'

export default function PluginsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<PluginView[]>('plugins', (t) => t.call('hub.plugins.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const t = d.conn?.transport

  return (
    <SettingsPage title="Plugins" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText="Auf diesem Mac sind keine Plugins installiert." onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {list.length ? (
        <Group>
          {list.map((x, i) => {
            const on = sw.value(x.id, x.enabled)
            return (
              <DetailRow
                key={x.id}
                first={i === 0}
                title={x.name}
                meta={[x.marketplace, x.version ? `v${x.version}` : null].filter(Boolean).join(' · ')}
                description={x.description}
                tags={
                  x.missing || x.warning ? (
                    <>
                      {x.missing ? <Tag variant="warn">fehlt am Mac</Tag> : null}
                      {x.warning ? <Tag variant="warn">{x.warning}</Tag> : null}
                    </>
                  ) : null
                }
                right={t ? <Toggle value={on} label={`Plugin ${x.name} ${on ? 'ausschalten' : 'einschalten'}`} onChange={(v) => void sw.toggle(x.id, v, () => t.call('hub.plugins.setEnabled', x.id, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        Plugins installierst du am Mac. Hier schaltest du sie an oder aus.
      </Txt>
    </SettingsPage>
  )
}
