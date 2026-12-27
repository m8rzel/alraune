// Runa as a figure: the desktop's 3D plush figure in a WebView (figurePage.ts). Until it is loaded, without WebGL and
// while the screen is not in front, a picture of the same mood stands there.
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { AppState, Image, Platform, View, type ImageSourcePropType, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native'
import { useIsFocused } from 'expo-router'
import { WebView } from 'react-native-webview'
import type { RunaRole } from '@/api/contract'
import { t } from '@/i18n'
import type { FigureLeaf, FigureMood } from '@/lib/runa'
import { useTheme } from '@/theme'
import { FIGURE_CODE } from './figurePage'

const STILL: Record<FigureMood, ImageSourcePropType> = {
  idle: require('@/assets/images/runa/idle.webp'),
  beat: require('@/assets/images/runa/beat.webp'),
  sleep: require('@/assets/images/runa/sleep.webp'),
  work: require('@/assets/images/runa/work.webp'),
  think: require('@/assets/images/runa/think.webp'),
  challenge: require('@/assets/images/runa/challenge.webp'),
  need: require('@/assets/images/runa/need.webp'),
  happy: require('@/assets/images/runa/happy.webp'),
}
const AVATAR: ImageSourcePropType = require('@/assets/images/runa/avatar.webp')
const ACCESSORY: Record<RunaRole, string> = { review: 'brille', product: 'krawatte', design: 'barett', customer: 'headset' }

/** Her in each role, for the role cards. */
export const ROLE_PICTURE: Record<RunaRole, ImageSourcePropType> = {
  review: require('@/assets/images/runa/brille.webp'),
  product: require('@/assets/images/runa/krawatte.webp'),
  design: require('@/assets/images/runa/barett.webp'),
  customer: require('@/assets/images/runa/headset.webp'),
}

export const moodPicture = (mood: FigureMood): ImageSourcePropType => STILL[mood]

export function RunaAvatar({ size, style }: { size: number; style?: StyleProp<ImageStyle> }) {
  return <Image source={AVATAR} resizeMode="contain" accessible={false} style={[{ width: size, height: size }, style]} />
}

/** The whole figure in a lilac circle. */
export function RunaBadge({ size, mood }: { size: number; mood?: FigureMood }) {
  const { c } = useTheme()
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.runa, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <Image source={mood ? STILL[mood] : AVATAR} resizeMode="contain" accessible={false} style={{ width: size * 0.92, height: size * 0.92 }} />
    </View>
  )
}

/** `state` goes in as JSON: only fixed words and numbers from this file, nothing from the chat. */
const page = (state: string, cy: number, zoom: number) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}canvas{display:block;width:100%;height:100%}</style><canvas id="c"></canvas>
<script>${FIGURE_CODE}</script>
<script>
const say = (m) => window.ReactNativeWebView.postMessage(m)
let figure
window.show = (s) => { figure.setMood(s.mood); figure.setAcc(s.acc); figure.setLeaves(s.leaves) }
try {
  const s = ${state}
  figure = Runa.create(document.getElementById('c'), { ...s, cy: ${cy}, zoom: ${zoom} }).start()
  // Only once something is really drawn, otherwise there is a gap between picture and figure
  setTimeout(() => requestAnimationFrame(() => say('live')), 120)
} catch (e) { say('failed') }
</script>`

/** cy: height the camera looks at (smaller = figure higher in the picture), zoom: size in the picture. Both only at the start. */
export function RunaFigure({ mood, leaves, role, cy = 0.38, zoom = 1, style }: { mood: FigureMood; leaves: FigureLeaf[]; role?: RunaRole | null; cy?: number; zoom?: number; style?: StyleProp<ViewStyle> }) {
  const focused = useIsFocused()
  const [front, setFront] = useState(AppState.currentState === 'active')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    // "inactive" (notification centre, app switcher) keeps the figure, only the background ends it
    const sub = AppState.addEventListener('change', (s) => setFront(s !== 'background'))
    return () => sub.remove()
  }, [])
  // The web version has no WebView
  const on = focused && front && !failed && Platform.OS !== 'web'
  return (
    <View style={style} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel={t('Runa, a plush mandrake')}>
      {on ? (
        <Live state={JSON.stringify({ mood, acc: role ? ACCESSORY[role] : null, leaves })} mood={mood} cy={cy} zoom={zoom} onFailed={() => setFailed(true)} />
      ) : (
        <Still mood={mood} />
      )}
    </View>
  )
}

const FILL = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const

function Still({ mood }: { mood: FigureMood }) {
  return <Image source={STILL[mood]} resizeMode="contain" accessible={false} style={[FILL, { width: '100%', height: '100%' }]} />
}

/** Every mount is a fresh page, so the picture stands there again until it is drawn. */
function Live({ state, mood, cy, zoom, onFailed }: { state: string; mood: FigureMood; cy: number; zoom: number; onFailed: () => void }) {
  const web = useRef<ComponentRef<typeof WebView>>(null)
  const [live, setLive] = useState(false)
  // The page is built once; later changes go in through show()
  const [html] = useState(() => page(state, cy, zoom))
  useEffect(() => {
    if (live) web.current?.injectJavaScript(`window.show(${state});true`)
  }, [live, state])
  return (
    <>
      {live ? null : <Still mood={mood} />}
      <WebView
        ref={web}
        source={{ html }}
        originWhitelist={['*']}
        // Nothing in this page leads anywhere
        onShouldStartLoadWithRequest={(r) => r.url === 'about:blank' || r.url.startsWith('data:')}
        onMessage={(e) => (e.nativeEvent.data === 'live' ? setLive(true) : onFailed())}
        onError={onFailed}
        onContentProcessDidTerminate={onFailed}
        onRenderProcessGone={onFailed}
        scrollEnabled={false}
        overScrollMode="never"
        style={[FILL, { backgroundColor: 'transparent', opacity: live ? 1 : 0.01 }]}
      />
    </>
  )
}
