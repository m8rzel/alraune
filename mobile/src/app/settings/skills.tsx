// Skills des Macs: Name, Beschreibung, Quelle, an/aus.
import type { SkillView } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useRemoteToggles, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Tag, Toggle, Txt } from '@/components/ui'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

export default function SkillsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<SkillView[]>('skills', (tp) => tp.call('hub.skills.list'))
  const sw = useRemoteToggles(d.reload)
  const list = d.data ?? []
  const tp = d.conn?.transport
  const active = list.filter((x) => sw.value(x.name, x.enabled)).length

  return (
    <SettingsPage title="Skills" subtitle={d.data ? t('{active} of {total} on', { active, total: list.length }) : d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!list.length} emptyText={t('No skills are installed on this Mac.')} onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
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
                tags={x.missing ? <Tag variant="warn">{t('missing on the Mac')}</Tag> : null}
                right={tp ? <Toggle value={on} label={on ? t('Turn off skill {name}', { name: x.name }) : t('Turn on skill {name}', { name: x.name })} onChange={(v) => void sw.toggle(x.name, v, () => tp.call('hub.skills.setEnabled', x.name, v))} /> : null}
              />
            )
          })}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        {t('You install skills on the Mac. Here you turn them on or off for new threads.')}
      </Txt>
    </SettingsPage>
  )
}
