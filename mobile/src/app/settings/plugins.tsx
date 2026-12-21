// Plugins des Macs: Name, Marktplatz, Version, Beschreibung, Warnungen, an/aus.
import type { PluginView } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Tag, Toggle, Txt } from '@/components/ui'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

export default function PluginsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<PluginView[]>('plugins', (tp) => tp.call('hub.plugins.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const tp = d.conn?.transport

  return (
    <SettingsPage title="Plugins" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText={t('No plugins are installed on this Mac.')} onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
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
                      {x.missing ? <Tag variant="warn">{t('missing on the Mac')}</Tag> : null}
                      {x.warning ? <Tag variant="warn">{x.warning}</Tag> : null}
                    </>
                  ) : null
                }
                right={tp ? <Toggle value={on} label={on ? t('Turn off plugin {name}', { name: x.name }) : t('Turn on plugin {name}', { name: x.name })} onChange={(v) => void sw.toggle(x.id, v, () => tp.call('hub.plugins.setEnabled', x.id, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        {t('You install plugins on the Mac. Here you turn them on or off.')}
      </Txt>
    </SettingsPage>
  )
}
