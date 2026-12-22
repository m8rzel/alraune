// The Mac's simulator: device frame, live picture (JPEGs in a WebView) and the fingers on it. The picture only runs while this
// component is mounted and the app is not in the background.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Image, View, type GestureResponderEvent } from 'react-native'
import { WebView } from 'react-native-webview'
import type { SimInput, SimRemoteSession } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { t } from '@/i18n'
import { ANGLE, Fingers, HOLD_MS, InputQueue, isLandscape } from '@/lib/simInput'

const ALIVE_EVERY_MS = 5_000
const RETRY_MS = 3_000

/** Only shows the picture; touches are handled natively. */
const page = (uri: string) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;background:#000;overflow:hidden}img{width:100%;height:100%;vertical-align:top}</style><img id="p" alt="">
<script>const p=document.getElementById('p'),say=m=>window.ReactNativeWebView.postMessage(m);p.onload=()=>say('picture');p.onerror=()=>{p.hidden=true;say('ended')};p.src=${JSON.stringify(uri)}</script>`

export function SimulatorDevice({
  session,
  threadId,
  transport,
  area,
  onQueue,
  onError,
}: {
  session: SimRemoteSession
  threadId: string
  transport: Transport
  area: { width: number; height: number }
  /** Hands out the way to send further input (buttons, keys) in the right order */
  onQueue: (push: (i: SimInput) => void) => void
  /** Must stay the same function between renders */
  onError: (err: unknown) => void
}) {
  const { screen, frame, orientation } = session
  const key = `${session.udid}:${session.openedAt}`
  const [image, setImage] = useState<{ key: string; uri: string | null } | null>(null)
  const [source, setSource] = useState<{ key: string; uri: string; n: number } | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const [visible, setVisible] = useState(AppState.currentState !== 'background')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setVisible(s !== 'background'))
    return () => sub.remove()
  }, [])

  useEffect(() => {
    let alive = true
    transport.call('remote.sim.frame', threadId).then(
      (uri) => alive && setImage({ key, uri: typeof uri === 'string' && uri.startsWith('data:image/') ? uri : null }),
      () => {}
    )
    return () => {
      alive = false
    }
  }, [transport, threadId, key])

  // Fetch an address, then a sign of life every few seconds; when the picture has ended, get a new one
  useEffect(() => {
    if (!visible) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const again = () => void (alive && (timer = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)))
    const check = async () => {
      try {
        const ok = await transport.call('remote.sim.alive', threadId)
        if (!alive) return
        if (!ok) return again()
      } catch (err) {
        // Mac unreachable for the moment or remote control turned off: say so and keep asking
        if (!alive) return
        onError(err)
      }
      timer = setTimeout(() => void check(), ALIVE_EVERY_MS)
    }
    transport.simPicture(threadId).then(
      (uri) => {
        if (!alive) return
        setSource({ key, uri, n: attempt })
        timer = setTimeout(() => void check(), ALIVE_EVERY_MS)
      },
      (err: unknown) => {
        if (!alive) return
        onError(err)
        again()
      }
    )
    return () => {
      alive = false
      clearTimeout(timer)
      setSource(null)
      setShown(null)
    }
  }, [transport, threadId, key, visible, attempt, onError])

  const queue = useMemo(() => new InputQueue((batch) => transport.call('remote.sim.input', threadId, batch), onError), [transport, threadId, onError])
  useEffect(() => onQueue((i) => queue.push(i)), [queue, onQueue])

  const box = frame ?? { width: screen.width, height: screen.height, screen: { x: 0, y: 0, width: screen.width, height: screen.height }, cornerRadius: 40 }
  const land = isLandscape(orientation)
  const scale = Math.max(0.1, Math.min(area.width / (land ? box.height : box.width), area.height / (land ? box.width : box.height), 1.2))
  const w = box.width * scale
  const h = box.height * scale
  const sw = box.screen.width * scale
  const sh = box.screen.height * scale

  const fingers = useMemo(() => new Fingers({ width: screen.width, height: screen.height }, (i) => queue.push(i)), [queue, screen.width, screen.height])
  const hold = useRef<ReturnType<typeof setInterval> | null>(null)
  const stopHold = () => {
    if (hold.current) clearInterval(hold.current)
    hold.current = null
  }
  useEffect(
    () => () => {
      if (hold.current) clearInterval(hold.current)
      fingers.end()
    },
    [fingers]
  )
  // locationX/Y are relative to the touched view, also when it is turned
  const touch = (e: GestureResponderEvent) => {
    fingers.update(e.nativeEvent.touches.slice(0, 2).map((p) => ({ x: (p.locationX / sw) * screen.width, y: (p.locationY / sh) * screen.height })))
    stopHold()
    hold.current = setInterval(() => fingers.hold(), HOLD_MS)
  }
  const lift = () => {
    stopHold()
    fingers.end()
  }

  const current = source?.key === key && source.n === attempt ? source : null
  const ready = !!current && shown === current.uri
  return (
    <View style={{ width: land ? h : w, height: land ? w : h, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: w, height: h, transform: [{ rotate: `${ANGLE[orientation]}deg` }] }}>
        {image?.key === key && image.uri ? (
          <Image source={{ uri: image.uri }} style={{ position: 'absolute', width: w, height: h }} resizeMode="stretch" accessible={false} />
        ) : (
          <View style={{ position: 'absolute', width: w, height: h, backgroundColor: '#000000', borderRadius: (box.cornerRadius + 14) * scale }} />
        )}
        <View style={{ position: 'absolute', left: box.screen.x * scale, top: box.screen.y * scale, width: sw, height: sh, borderRadius: box.cornerRadius * scale, overflow: 'hidden', backgroundColor: '#000000' }}>
          {current ? (
            <View pointerEvents="none" style={{ flex: 1 }}>
              <WebView
                key={current.uri}
                source={{ html: page(current.uri) }}
                originWhitelist={['*']}
                scrollEnabled={false}
                style={{ flex: 1, backgroundColor: '#000000' }}
                onShouldStartLoadWithRequest={(r) => r.url === 'about:blank'}
                onMessage={(e) => {
                  if (e.nativeEvent.data === 'picture') setShown(current.uri)
                  else {
                    setShown(null)
                    setTimeout(() => setAttempt((n) => (n === current.n ? n + 1 : n)), RETRY_MS)
                  }
                }}
                onContentProcessDidTerminate={() => setAttempt((n) => n + 1)}
              />
            </View>
          ) : null}
          {ready ? null : (
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator color="#ffffff" />
            </View>
          )}
          <View
            accessible
            accessibilityLabel={t('Screen of {device}', { device: session.name })}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            onStartShouldSetResponder={() => ready}
            onResponderTerminationRequest={() => false}
            onResponderGrant={touch}
            onResponderStart={touch}
            onResponderMove={touch}
            onResponderEnd={(e) => e.nativeEvent.touches.length && touch(e)}
            onResponderRelease={lift}
            onResponderTerminate={lift}
          />
        </View>
      </View>
    </View>
  )
}
