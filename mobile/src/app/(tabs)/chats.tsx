// Chats without a project of all Macs, newest first – the "Chats" group of the desktop sidebar as its own tab.
// Incognito chats never get here: the Mac keeps them in memory only and does not list them.
import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { router } from 'expo-router'
import { Search } from 'lucide-react-native'
import { Header, Screen } from '@/components/Screen'
import { matchesThread, ThreadRow, type ThreadEntry, useChats } from '@/components/ThreadList'
import { ThreadMenu } from '@/components/ThreadMenu'
import { Display, Empty, Loading, Notice, Txt } from '@/components/ui'
import { t, tn } from '@/i18n'
import { useRemote } from '@/state/remote'
import { fonts, useTheme } from '@/theme'

export default function Chats() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const chats = useChats()
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<ThreadEntry | null>(null)
  const needle = q.trim().toLowerCase()
  const list = chats.threads.filter((x) => matchesThread(x, needle))
  const none = !chats.threads.length

  return (
    <Screen gap={4} header={<Header nav="menu" />}>
      <View style={{ paddingTop: 4, paddingBottom: 10, gap: 2 }}>
        <Display size={28}>{t('Chats')}</Display>
        <Txt size={13} color={c.muted}>
          {none ? t('Chats without a project') : tn(chats.threads.length, '{count} chat without a project', '{count} chats without a project')}
        </Txt>
      </View>

      {none ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingHorizontal: 12, marginBottom: 8, borderRadius: 21, backgroundColor: c.raised2 }}>
          <Search size={17} color={c.muted} strokeWidth={1.8} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('Search chats')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Search chats')}
            returnKeyType="search"
            style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 42 }}
          />
        </View>
      )}

      {chats.error ? <Notice tone="error" text={chats.error} action={t('Retry')} onAction={() => void chats.reload()} /> : null}
      {chats.loading && none ? <Loading /> : null}
      {/* The rows bring their own side padding for the highlight; pull it out so the titles line up with the heading */}
      <View style={{ marginHorizontal: -14 }}>
        {list.map((x) => (
          <ThreadRow
            key={`${x.macId}:${x.thread.id}`}
            x={x}
            hideProject
            showDevice={conns.length > 1}
            onPress={() => router.push({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })}
            onLongPress={() => setPicked(x)}
          />
        ))}
      </View>
      {none && !chats.loading && !chats.error ? <Empty text={t('No chats yet. Start one with the pencil at the top.')} /> : null}
      {!none && !list.length ? <Empty text={t('No chat found.')} /> : null}
      <ThreadMenu target={picked && { thread: picked.thread, macId: picked.macId }} onClose={() => setPicked(null)} />
    </Screen>
  )
}
