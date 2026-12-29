// The Mac's simulator (iPhone or Android) of a thread, full screen: live picture to touch, below it Home, rotate, keyboard and photo.
// Without a device the ones on the Mac are listed. Approvals of the agent can be answered here as well.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Platform, ScrollView, Share, TextInput, View } from 'react-native'
import { cacheDirectory, writeAsStringAsync } from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, ArrowUp, Camera, CornerDownLeft, Delete, House, Keyboard as KeyboardIcon, RotateCw, Smartphone, Square } from 'lucide-react-native'
import type { SimInput, SimRemoteDevice, SimRemoteState, ThreadDetail } from '@/api/contract'
import { errorText } from '@/api/transport'
import { DecisionCard } from '@/components/Messages'
import { FloatPill, floatSurface, Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { SimulatorDevice } from '@/components/SimulatorDevice'
import { Button, Display, Dot, Empty, IconButton, Loading, Notice, Txt } from '@/components/ui'
import { t } from '@/i18n'
import { turned } from '@/lib/simInput'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSimulator } from '@/state/simulator'
import { fonts, useTheme } from '@/theme'

const MISSING: Record<NonNullable<SimRemoteState['missing']>, string> = {
  xcode: 'Xcode is not set up on this Mac. Install it from the App Store and open it once.',
  runtime: 'Xcode on this Mac has no iOS simulator yet. Add iOS in Xcode under Settings → Components.',
  helper: 'The helper program for the live picture is missing on this Mac. Open the simulator in Alraune on the Mac once; it shows how to install it.',
}
const NOTICE_MS = 5_000

export default function SimulatorScreen() {
  const { c, isDark } = useTheme()
  const insets = useSafeAreaInsets()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn } = useRemote()
  const cn = conn(mac)
  const tp = cn?.transport
  const act = useAction()
  const state = useSimulator(mac, id)
  const sim = state.data
  const session = sim?.session ?? null
  const android = session?.platform === 'android'
  const thread = useMacData<ThreadDetail>(mac, `thread:${id}`, (tr) => tr.call('threads.get', id), (e) => e.type === 'decision.updated' && e.threadId === id)
  const open = thread.data?.decisions.filter((d) => d.status === 'open') ?? []

  const [area, setArea] = useState<{ width: number; height: number } | null>(null)
  const [sheet, setSheet] = useState(false)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<'photo' | 'rotate' | 'text' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [note])

  const push = useRef<(i: SimInput) => void>(() => {})
  const onQueue = useCallback((fn: (i: SimInput) => void) => void (push.current = fn), [])
  const onError = useCallback((err: unknown) => setNote(errorText(err)), [])

  const choose = (udid: string) => {
    setSheet(false)
    if (tp) void act(() => tp.call('remote.sim.open', id, udid)).then((ok) => ok && void state.reload())
  }
  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    if (busy) return false
    setBusy(what)
    const ok = await act(fn)
    setBusy(null)
    return ok
  }
  const photo = () =>
    tp &&
    void run('photo', async () => {
      const p = await tp.call('remote.sim.photo', id)
      const uri = `${cacheDirectory}${p.name.replace(/[^\w. -]+/g, '_')}`
      await writeAsStringAsync(uri, p.data, { encoding: 'base64' })
      // Android's share sheet takes files only through expo-sharing
      if (Platform.OS === 'android') await Sharing.shareAsync(uri, { mimeType: 'image/png' })
      else await Share.share({ url: uri })
    })
  const rotate = () => tp && session && void run('rotate', () => tp.call('remote.sim.rotate', id, turned(session.orientation)))
  const sendText = () => {
    if (!tp || !text) return
    void run('text', () => tp.call('remote.sim.text', id, text)).then((ok) => ok && setText(''))
  }
  const repair = () =>
    tp &&
    Alert.alert(t('Make the simulator respond again?'), t('Its home screen restarts and apps that are running in the simulator close.'), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('Restart home screen'), onPress: () => void act(() => tp.call('remote.sim.repair', id)).then(() => void state.reload()) },
    ])

  const offline = cn?.state === 'offline'
  const free = [...(sim?.devices ?? [])].sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked))
  // One list per platform, with a heading as soon as there are both; the shorter one first, it would not be seen below the other
  const groups = [
    { title: 'iPhone', items: free.filter((d) => d.platform !== 'android').map(deviceItem) },
    { title: 'Android', items: free.filter((d) => d.platform === 'android').map(deviceItem) },
  ]
    .filter((g) => g.items.length)
    .sort((x, y) => x.items.length - y.items.length)
  const lists = groups.map((g) => (
    <View key={g.title} style={{ gap: 4 }}>
      {groups.length > 1 ? (
        <Txt size={13} color={c.muted} style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          {g.title}
        </Txt>
      ) : null}
      <SheetList items={g.items} selected={session?.udid} onSelect={choose} />
    </View>
  ))
  const usable = !!session && !offline

  const bar = usable ? (
    <View style={{ paddingHorizontal: 14, paddingTop: 8, paddingBottom: typing ? 8 : insets.bottom + 8, gap: 10, backgroundColor: c.bg }}>
      {typing ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <TextInput
            value={text}
            onChangeText={setText}
            maxLength={5000}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            submitBehavior="submit"
            onSubmitEditing={() => (text ? sendText() : push.current({ type: 'key', code: 'Enter' }))}
            placeholder={t('Text for the simulator')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Text for the simulator')}
            style={{ flex: 1, height: 44, borderRadius: 22, paddingHorizontal: 16, backgroundColor: c.raised2, color: c.ink, fontFamily: fonts.regular, fontSize: 16 }}
          />
          <IconButton label={t('Delete')} onPress={() => push.current({ type: 'key', code: 'Backspace' })} icon={<Delete size={20} color={c.ink} strokeWidth={1.9} />} />
          <IconButton label={t('Return')} onPress={() => push.current({ type: 'key', code: 'Enter' })} icon={<CornerDownLeft size={20} color={c.ink} strokeWidth={1.9} />} />
          <IconButton label={t('Send text')} filled disabled={!text || busy === 'text'} onPress={sendText} icon={<ArrowUp size={20} color={c.ink} strokeWidth={2} />} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly' }}>
        {android ? <IconButton label={t('Back')} filled onPress={() => push.current({ type: 'button', name: 'back' })} icon={<ArrowLeft size={20} color={c.ink} strokeWidth={1.9} />} /> : null}
        <IconButton label="Home" filled onPress={() => push.current({ type: 'button', name: 'home' })} icon={<House size={20} color={c.ink} strokeWidth={1.9} />} />
        {android ? <IconButton label={t('Recent apps')} filled onPress={() => push.current({ type: 'button', name: 'app-switcher' })} icon={<Square size={18} color={c.ink} strokeWidth={1.9} />} /> : null}
        <IconButton label={t('Rotate')} filled disabled={busy === 'rotate'} onPress={rotate} icon={<RotateCw size={20} color={c.ink} strokeWidth={1.9} />} />
        <IconButton label={typing ? t('Hide keyboard') : t('Show keyboard')} filled onPress={() => setTyping((x) => !x)} icon={<KeyboardIcon size={20} color={typing ? c.accent : c.ink} strokeWidth={1.9} />} />
        <IconButton label={t('Take photo')} filled disabled={busy === 'photo'} onPress={photo} icon={busy === 'photo' ? <ActivityIndicator size="small" color={c.ink} /> : <Camera size={20} color={c.ink} strokeWidth={1.9} />} />
      </View>
    </View>
  ) : null

  return (
    <Screen
      scroll={false}
      header={
        <Header
          nav="close"
          onNew={null}
          title={session?.name ?? t('Simulator')}
          subtitle={[session?.runtime, cn?.mac.name].filter(Boolean).join(' · ')}
          right={session ? <FloatPill items={[{ label: t('Choose device'), onPress: () => setSheet(true), icon: <Smartphone size={18} color={c.ink} strokeWidth={1.9} /> }]} /> : undefined}
        />
      }
      footer={bar}
    >
      <View style={{ flex: 1, paddingHorizontal: 14, gap: 10 }}>
        {offline ? <Notice tone="error" text={cn?.error ?? t('Mac unreachable.')} /> : null}
        {state.error && !offline ? <Notice tone="error" text={state.error} action={t('Retry')} onAction={() => void state.reload()} /> : null}
        {sim?.error && !sim.opening ? <Notice tone="error" text={sim.error} /> : null}
        {note ? <Notice tone="error" text={note} /> : null}
        {session?.inputBlocked ? <Notice tone="warn" text={t('Xcode currently holds the input of this simulator, so taps do nothing.')} action={t('Fix')} onAction={repair} /> : null}

        {sim?.opening != null ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
            <ActivityIndicator color={c.muted} />
            <Txt size={14} color={c.muted}>
              {sim.opening ? t('{device} is starting …', { device: sim.opening }) : t('Starting …')}
            </Txt>
          </View>
        ) : usable && session && tp ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }} onLayout={(e) => setArea({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
            {area ? <SimulatorDevice key={`${session.udid}:${session.openedAt}`} session={session} threadId={id} transport={tp} area={area} onQueue={onQueue} onError={onError} /> : null}
            {/* Lies over the frame, so that the device does not change its size with every step */}
            {session.agentStep ? (
              <View pointerEvents="none" accessibilityLiveRegion="polite" style={[floatSurface(c, isDark), { position: 'absolute', top: -6, maxWidth: '96%', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, height: 32, borderRadius: 16, backgroundColor: c.pop }]}>
                <Dot kind="run" size={7} />
                <Txt size={13} weight="medium" lines={1}>
                  {t('The agent is operating: {step}', { step: session.agentStep })}
                </Txt>
              </View>
            ) : null}
          </View>
        ) : state.loading && !sim ? (
          <Loading />
        ) : sim && !sim.available ? (
          <Empty text={t('There is no simulator for this thread. It needs a computer with Xcode or the Android SDK and a thread that works directly on it.')} />
        ) : sim?.missing ? (
          <Notice tone="warn" text={t(MISSING[sim.missing])} action={t('Retry')} onAction={() => void state.reload()} />
        ) : sim && !session ? (
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 20, gap: 4 }}>
            <Display size={26}>{t('Choose a simulator')}</Display>
            <Txt size={14} color={c.muted} style={{ marginBottom: 8 }}>
              {t('It starts on {mac}; you see and operate it here.', { mac: cn?.mac.name ?? 'Mac' })}
            </Txt>
            {lists.length ? lists : <Empty text={t('No simulator on this computer.')} />}
          </ScrollView>
        ) : null}
      </View>

      {open.length && tp ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '75%', backgroundColor: c.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28 }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 6, gap: 10 }}>
            {open.map((d) => (
              <DecisionCard key={d.id} decision={d} transport={tp} onDecided={() => void thread.reload()} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={t('Choose device')}>
        {lists}
        <View style={{ padding: 12 }}>
          <Button
            title={t('Close simulator')}
            variant="sec"
            onPress={() => {
              setSheet(false)
              if (tp) void act(() => tp.call('remote.sim.close', id)).then((ok) => ok && router.canGoBack() && router.back())
            }}
          />
        </View>
      </BottomSheet>
    </Screen>
  )
}

function deviceItem(d: SimRemoteDevice) {
  return {
    id: d.udid,
    label: d.name,
    subtitle: [d.runtime, d.running ? t('on') : null].filter(Boolean).join(' · '),
    disabledHint: d.blocked === 'in-use' ? t('in use by another thread') : d.blocked === 'elsewhere' ? t('started outside Alraune; open it on the Mac first') : undefined,
  }
}
