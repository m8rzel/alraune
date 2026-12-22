// The Mac's permissions (read only): level and sensitive list. Changing them is deliberately only possible on the Mac.
import { View } from 'react-native'
import { Lock } from 'lucide-react-native'
import type { PermissionLevel, PermissionsSummary, SensitiveId } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Label, Radio, Tag, Txt } from '@/components/ui'
import { localeTag, t } from '@/i18n'
import { useTheme } from '@/theme'

// Like PERMISSION_LEVELS and SENSITIVE_ITEMS on the desktop (src/shared/api/phase2.ts); English source text for t()
const LEVELS: { id: PermissionLevel; label: string; hint: string }[] = [
  { id: 'free', label: 'Free', hint: 'Everything without asking. Only what is explicitly denied stays blocked.' },
  { id: 'workspace', label: 'Free in the working folder', hint: 'Read anywhere, write and run in the working folder without asking. Asks only for sensitive actions.' },
  { id: 'ask', label: 'Ask', hint: 'Every command except the “no confirmation” patterns needs your approval.' },
]
const SENSITIVE: { id: SensitiveId; label: string; hint: string }[] = [
  { id: 'outsideWrite', label: 'Deleting or overwriting outside the working folder', hint: 'rm, mv, cp, sed -i, redirects to paths outside' },
  { id: 'sudo', label: 'sudo and elevated privileges', hint: 'sudo, doas, su, pkexec' },
  { id: 'publish', label: 'git push and publishing', hint: 'git push, npm publish, docker push, gh release …' },
  { id: 'credentials', label: 'Keys and credentials', hint: '~/.ssh, ~/.aws, Keychain, .env outside …' },
  { id: 'system', label: 'System settings', hint: 'defaults write, launchctl, crontab …' },
  { id: 'remote', label: 'Commands on other machines', hint: 'ssh, scp, sftp, rsync' },
]

export default function PermissionsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<PermissionsSummary>('permissions', (tp) => tp.call('permissions.global.get'))
  const p = d.data

  return (
    <SettingsPage title={t('Permissions')} subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.accentSoft }}>
        <Lock size={16} color={c.link} strokeWidth={1.8} />
        <Txt size={13} color={c.link} style={{ flex: 1 }}>
          {t('View only. You change permissions on the Mac under Settings → Permissions – so nobody can loosen them from a phone.')}
        </Txt>
      </View>
      <DataState loading={d.loading} error={d.error} hasData={!!p} empty={false} emptyText="" onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {p ? (
        <>
          <View style={{ gap: 8 }}>
            <Label>{t('Level')}</Label>
            <Group>
              {LEVELS.map((l, i) => (
                <DetailRow key={l.id} first={i === 0} left={<Radio on={p.level === l.id} />} title={t(l.label)} description={t(l.hint)} label={p.level === l.id ? t('{label}, active', { label: t(l.label) }) : t(l.label)} />
              ))}
            </Group>
          </View>
          <View style={{ gap: 8 }}>
            <Label>{t('Sensitive – ask first')}</Label>
            <Group>
              {SENSITIVE.map((s, i) => {
                const asks = p.sensitive[s.id]
                return <DetailRow key={s.id} first={i === 0} title={t(s.label)} meta={t(s.hint)} right={asks ? <Tag variant="ok">{t('asks')}</Tag> : <Tag variant="warn">{t('doesn’t ask')}</Tag>} />
              })}
            </Group>
            <Txt size={12.5} color={c.muted}>
              {p.level === 'workspace' ? t('The list applies at the “Free in the working folder” level.') : t('The list only takes effect at the “Free in the working folder” level.')}
            </Txt>
          </View>
          {p.updatedAt ? (
            <Txt size={12} color={c.muted} style={{ textAlign: 'center' }}>
              {t('Last changed on the Mac: {date}', { date: new Date(p.updatedAt).toLocaleString(localeTag(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) })}
            </Txt>
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  )
}
