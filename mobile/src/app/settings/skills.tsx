// Skills des Macs: Name, Beschreibung, Quelle, an/aus.
import type { SkillView } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Tag, Toggle, Txt } from '@/components/ui'
import { useTheme } from '@/theme'

export default function SkillsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<SkillView[]>('skills', (t) => t.call('hub.skills.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const t = d.conn?.transport
  const active = list.filter((x) => sw.value(x.name, x.enabled)).length

  return (
    <SettingsPage title="Skills" subtitle={d.data ? `${active} von ${list.length} an` : d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText="Auf diesem Mac sind keine Skills installiert." onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {list.length ? (
        <Group>
          {list.map((x, i) => {
            const on = sw.value(x.name, x.enabled)
            return (
              <DetailRow
                key={x.name}
                first={i === 0}
                title={x.name}
                meta={x.source}
                description={x.description}
                tags={x.missing ? <Tag variant="warn">fehlt am Mac</Tag> : null}
                right={t ? <Toggle value={on} label={`Skill ${x.name} ${on ? 'ausschalten' : 'einschalten'}`} onChange={(v) => void sw.toggle(x.name, v, () => t.call('hub.skills.setEnabled', x.name, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        Skills installierst du am Mac. Hier schaltest du sie für neue Threads an oder aus.
      </Txt>
    </SettingsPage>
  )
}
