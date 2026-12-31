// Images and videos an agent attached (result_attach), directly in the chat like on the desktop. The preview comes from the
// Mac; tapping opens the image large or plays the video (streamed from the Mac). A long press offers saving, sharing and copying.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, View, type GestureResponderEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import * as Haptics from 'expo-haptics'
import { Ellipsis, Image as ImageIcon, Play, Video, X } from 'lucide-react-native'
import type { Message } from '@/api/contract'
import { errorText } from '@/api/transport'
import { fileName } from '@/lib/attachments'
import { afterSheet } from '@/lib/afterSheet'
import { copyImage, saveMedia, shareMedia } from '@/lib/mediaFile'
import { useFileThumb } from '@/lib/thumbs'
import { useAction } from '@/lib/useAction'
import { zoomScript } from '@/lib/webZoom'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { FloatButton } from './Screen'
import { BottomSheet, SheetList } from './Sheet'
import { Txt } from './ui'
import { ZoomWeb } from './ZoomWeb'
import { t } from '@/i18n'

interface MediaFile {
  path: string
  kind: 'image' | 'video'
  mtime: number
}

/** Attached images and videos of a message; files Alraune only noticed in the working folder stay on the Mac. */
export function attachedMedia(m: Message): MediaFile[] {
  if (m.kind !== 'result_files' || m.meta?.attached !== true || !Array.isArray(m.meta.files)) return []
  return (m.meta.files as Partial<MediaFile>[])
    .filter((f) => typeof f?.path === 'string' && (f.kind === 'image' || f.kind === 'video'))
    .map((f) => ({ path: f.path!, kind: f.kind!, mtime: Number(f.mtime) || 0 }))
}

export function ChatMedia({ m, macId, threadTitle }: { m: Message; macId: string; threadTitle?: string }) {
  const { c } = useTheme()
  const files = attachedMedia(m)
  const [open, setOpen] = useState<MediaFile | null>(null)
  return (
    <View style={{ gap: 8 }}>
      {threadTitle ? (
        <Txt size={13} color={c.muted} lines={1}>
          {threadTitle}
        </Txt>
      ) : null}
      {m.content.trim() ? (
        <Txt size={14} color={c.muted}>
          {m.content}
        </Txt>
      ) : null}
      {files.map((f) => (
        <MediaTile key={f.path} f={f} macId={macId} onPress={() => setOpen(f)} />
      ))}
      {open ? <MediaViewer f={open} macId={macId} onClose={() => setOpen(null)} /> : null}
    </View>
  )
}

type Done = 'saved' | 'copied'

/** Long-press menu of an image or video. `sheet` belongs next to the picture, `note` on top of it. */
function useMediaMenu(f: MediaFile, macId: string): { open: () => void; sheet: ReactNode; note: ReactNode } {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const act = useAction()
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Done | null>(null)
  useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(null), 1800)
    return () => clearTimeout(timer)
  }, [done])
  const run = async (id: string) => {
    if (!transport || busy) return
    setBusy(true)
    const ok = await act(() => (id === 'save' ? saveMedia(transport, f) : id === 'copy' ? copyImage(transport, f) : shareMedia(transport, f)))
    setBusy(false)
    if (ok && id !== 'share') setDone(id === 'save' ? 'saved' : 'copied')
  }
  return {
    open: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
      setVisible(true)
    },
    sheet: (
      <BottomSheet visible={visible} onClose={() => setVisible(false)} title={fileName(f.path)}>
        <SheetList
          items={[
            { id: 'save', label: f.kind === 'video' ? t('Save video') : t('Save image') },
            { id: 'share', label: t('Share') },
            ...(f.kind === 'image' ? [{ id: 'copy', label: t('Copy') }] : []),
          ]}
          onSelect={(id) => {
            setVisible(false)
            afterSheet(() => void run(id))
          }}
        />
      </BottomSheet>
    ),
    note:
      busy || done ? (
        <View pointerEvents="none" style={{ position: 'absolute', bottom: 12, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.7)' }}>
          {busy ? <ActivityIndicator size="small" color="#fff" /> : null}
          <Txt size={13} color="#fff">
            {busy ? t('Loading from the Mac …') : done === 'saved' ? t('Saved to your photos') : t('Copied')}
          </Txt>
        </View>
      ) : null,
  }
}

/** Fixed height, so that the history does not jump when the preview arrives. */
function MediaTile({ f, macId, onPress }: { f: MediaFile; macId: string; onPress: () => void }) {
  const { c } = useTheme()
  const { uri, loading, error, retry } = useFileThumb(macId, f.path, f.mtime, 1000)
  const menu = useMediaMenu(f, macId)
  const name = fileName(f.path)
  const Icon = f.kind === 'video' ? Video : ImageIcon
  // Without a picture a tap on an image tries again; a video plays even without a preview
  const failed = !!error && f.kind === 'image'
  return (
    <Pressable
      onPress={failed ? retry : onPress}
      delayLongPress={320}
      onLongPress={menu.open}
      accessibilityHint={t('Long press to save or share')}
      accessibilityActions={[{ name: 'longpress', label: t('Save or share') }]}
      onAccessibilityAction={menu.open}
      accessibilityRole="button"
      accessibilityLabel={f.kind === 'video' ? t('Play video {name}', { name }) : t('Image: {name}', { name })}
      style={({ pressed }) => ({ height: 260, borderRadius: 18, borderWidth: 1, borderColor: c.line, backgroundColor: c.raised2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
    >
      {uri ? (
        <Image source={{ uri }} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
      ) : (
        <View style={{ alignItems: 'center', gap: 8, padding: 16 }}>
          {loading ? <ActivityIndicator color={c.muted} /> : <Icon size={28} color={c.muted} strokeWidth={1.6} />}
          <Txt size={13} color={c.muted} lines={1}>
            {name}
          </Txt>
          {failed ? (
            <>
              <Txt size={13} color={c.muted} lines={4} style={{ textAlign: 'center' }}>
                {error}
              </Txt>
              <Txt size={14} weight="medium" color={c.link}>
                {t('Try again')}
              </Txt>
            </>
          ) : null}
        </View>
      )}
      {f.kind === 'video' ? (
        <View pointerEvents="none" style={{ position: 'absolute', width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
          <Play size={24} color="#fff" fill="#fff" />
        </View>
      ) : null}
      {menu.note}
      {menu.sheet}
    </Pressable>
  )
}

function MediaViewer({ f, macId, onClose }: { f: MediaFile; macId: string; onClose: () => void }) {
  const insets = useSafeAreaInsets()
  const menu = useMediaMenu(f, macId)
  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}>
        <View style={{ paddingHorizontal: 16, height: 50, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <FloatButton icon={<X size={20} color="#fff" strokeWidth={1.9} />} label={t('Close')} onPress={onClose} />
          <FloatButton icon={<Ellipsis size={20} color="#fff" strokeWidth={1.9} />} label={t('Save or share')} onPress={menu.open} />
        </View>
        {f.kind === 'video' ? <VideoPlayer f={f} macId={macId} /> : <LargeImage f={f} macId={macId} onHold={menu.open} />}
        {menu.note}
      </View>
      {menu.sheet}
    </Modal>
  )
}

const MEDIA_PAGE = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=8"><style>html,body{margin:0;height:100%;background:#000}img,video{display:block;width:100%;height:100%;object-fit:contain}</style>'
/** Android: the preview at once, the original as soon as it is there */
const picturePage = (uri: string) => `${MEDIA_PAGE}<img alt="" src=${JSON.stringify(uri)}><script>window.__lsOriginal=function(u){var i=new Image();i.onload=function(){document.querySelector('img').src=u};i.src=u}</script>`
/** Android's WebView offers a bare video address as a download instead of playing it. */
const videoPage = (uri: string) => `${MEDIA_PAGE}<video controls autoplay playsinline src=${JSON.stringify(uri)}></video>`

/** Address of the picture itself: the preview (2000 px) gets blurry when zoomed in. Older Macs only hand out videos. */
function useOriginal(f: MediaFile, macId: string): string | null {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const [original, setOriginal] = useState<string | null>(null)
  useEffect(() => {
    if (!transport || !/\.(png|jpe?g|webp)$/i.test(f.path)) return
    let alive = true
    transport.mediaUrl(f.path).then(
      (uri) => alive && setOriginal(uri),
      () => {}
    )
    return () => {
      alive = false
    }
  }, [transport, f.path])
  return original
}

function LargeImage({ f, macId, onHold }: { f: MediaFile; macId: string; onHold: () => void }) {
  const { uri, loading, error } = useFileThumb(macId, f.path, f.mtime, 2000)
  const original = useOriginal(f, macId)
  return (
    <View style={{ flex: 1 }}>
      {!uri ? (
        <Centered text={loading ? undefined : (error ?? t('The preview could not be loaded.'))} />
      ) : Platform.OS === 'android' ? (
        // ScrollView only zooms on iOS
        <WebPicture uri={uri} original={original} label={fileName(f.path)} />
      ) : (
        <ScrollPicture uri={uri} original={original} label={fileName(f.path)} onHold={onHold} />
      )}
    </View>
  )
}

function WebPicture({ uri, original, label }: { uri: string; original: string | null; label: string }) {
  const web = useRef<ComponentRef<typeof WebView>>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (ready && original) web.current?.injectJavaScript(`window.__lsOriginal && window.__lsOriginal(${JSON.stringify(original)}); true;`)
  }, [ready, original])
  return (
    <ZoomWeb
      webRef={web}
      source={{ html: picturePage(uri) }}
      injectedJavaScript={zoomScript}
      onLoadEnd={() => setReady(true)}
      originWhitelist={['*']}
      accessibilityLabel={label}
      style={{ flex: 1, backgroundColor: '#000' }}
    />
  )
}

/** Two taps within this time zoom */
const DOUBLE_TAP_MS = 320

function ScrollPicture({ uri, original, label, onHold }: { uri: string; original: string | null; label: string; onHold: () => void }) {
  const [area, setArea] = useState({ width: 0, height: 0 })
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const zoom = useRef(1)
  const lastTap = useRef(0)
  const tap = (e: GestureResponderEvent) => {
    const now = Date.now()
    const double = now - lastTap.current < DOUBLE_TAP_MS
    lastTap.current = double ? 0 : now
    if (!double) return
    // In the picture's own coordinates, whatever the current zoom
    const { locationX, locationY } = e.nativeEvent
    const size = zoom.current > 1.05 ? 1 : 1 / 2.5
    const width = area.width * size
    const height = area.height * size
    scroll.current?.scrollResponderZoomTo({ x: size === 1 ? 0 : locationX * (1 - size), y: size === 1 ? 0 : locationY * (1 - size), width, height, animated: true })
  }
  const fill = { width: area.width, height: area.height }
  // iOS draws a picture only as fine as its size on the screen: lay it out larger and scale it down, so zooming finds detail
  const fine = { width: area.width * 2.5, height: area.height * 2.5, position: 'absolute' as const, top: 0, left: 0, transformOrigin: 'top left' as const, transform: [{ scale: 1 / 2.5 }] }
  return (
    <ScrollView
      ref={scroll}
      maximumZoomScale={5}
      minimumZoomScale={1}
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={(e) => (zoom.current = e.nativeEvent.zoomScale ?? 1)}
      onLayout={(e) => setArea(e.nativeEvent.layout)}
    >
      <Pressable delayLongPress={320} onLongPress={onHold} onPress={tap}>
        <Image source={{ uri }} resizeMode="contain" accessibilityLabel={label} accessibilityIgnoresInvertColors style={fill} />
        {original ? (
          // Not a target for touches: the place of a tap would count in its larger size
          <View pointerEvents="none" style={[fill, { position: 'absolute' }]}>
            <Image source={{ uri: original }} resizeMode="contain" fadeDuration={0} accessible={false} style={fine} />
          </View>
        ) : null}
      </Pressable>
    </ScrollView>
  )
}

function VideoPlayer({ f, macId }: { f: MediaFile; macId: string }) {
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const [state, setState] = useState<{ uri?: string; error?: string }>({})
  useEffect(() => {
    if (!transport) return
    let alive = true
    transport.mediaUrl(f.path).then(
      (uri) => alive && setState({ uri }),
      (err: unknown) => alive && setState({ error: errorText(err) })
    )
    return () => {
      alive = false
    }
  }, [transport, f.path])
  if (state.error) return <Centered text={state.error} />
  if (!state.uri) return <Centered />
  const { uri } = state
  return (
    <WebView
      source={Platform.OS === 'android' ? { html: videoPage(uri) } : { uri }}
      originWhitelist={['*']}
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(req) => req.url === uri}
      onError={(e) => setState({ error: e.nativeEvent.description || t('The preview could not be loaded.') })}
      style={{ flex: 1, backgroundColor: '#000' }}
    />
  )
}

function Centered({ text }: { text?: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      {text ? (
        <Txt size={14} color="#ccc" style={{ textAlign: 'center' }}>
          {text}
        </Txt>
      ) : (
        <ActivityIndicator color="#fff" />
      )}
    </View>
  )
}
