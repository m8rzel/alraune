// Images and videos an agent attached (result_attach), directly in the chat like on the desktop. The preview comes from the
// Mac; tapping opens the image large or plays the video (streamed from the Mac, nothing is stored on the phone).
import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { Image as ImageIcon, Play, Video, X } from 'lucide-react-native'
import type { Message } from '@/api/contract'
import { errorText } from '@/api/transport'
import { fileName } from '@/lib/attachments'
import { useFileThumb } from '@/lib/thumbs'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { FloatButton } from './Screen'
import { Txt } from './ui'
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

/** Fixed height, so that the history does not jump when the preview arrives. */
function MediaTile({ f, macId, onPress }: { f: MediaFile; macId: string; onPress: () => void }) {
  const { c } = useTheme()
  const uri = useFileThumb(macId, f.path, f.mtime, 1000)
  const name = fileName(f.path)
  const Icon = f.kind === 'video' ? Video : ImageIcon
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={f.kind === 'video' ? t('Play video {name}', { name }) : t('Image: {name}', { name })}
      style={({ pressed }) => ({ height: 260, borderRadius: 18, borderWidth: 1, borderColor: c.line, backgroundColor: c.raised2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
    >
      {uri ? (
        <Image source={{ uri }} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
      ) : (
        <View style={{ alignItems: 'center', gap: 8, padding: 16 }}>
          <Icon size={28} color={c.muted} strokeWidth={1.6} />
          <Txt size={13} color={c.muted} lines={1}>
            {name}
          </Txt>
        </View>
      )}
      {f.kind === 'video' ? (
        <View pointerEvents="none" style={{ position: 'absolute', width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' }}>
          <Play size={24} color="#fff" fill="#fff" />
        </View>
      ) : null}
    </Pressable>
  )
}

function MediaViewer({ f, macId, onClose }: { f: MediaFile; macId: string; onClose: () => void }) {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top + 4, paddingBottom: insets.bottom + 8 }}>
        <View style={{ paddingHorizontal: 16, height: 50, justifyContent: 'center', alignItems: 'flex-start' }}>
          <FloatButton icon={<X size={20} color="#fff" strokeWidth={1.9} />} label={t('Close')} onPress={onClose} />
        </View>
        {f.kind === 'video' ? <VideoPlayer f={f} macId={macId} /> : <LargeImage f={f} macId={macId} />}
      </View>
    </Modal>
  )
}

const MEDIA_PAGE = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5"><style>html,body{margin:0;height:100%;background:#000}img,video{display:block;width:100%;height:100%;object-fit:contain}</style>'
const zoomPage = (uri: string) => `${MEDIA_PAGE}<img alt="" src=${JSON.stringify(uri)}>`
/** Android's WebView offers a bare video address as a download instead of playing it. */
const videoPage = (uri: string) => `${MEDIA_PAGE}<video controls autoplay playsinline src=${JSON.stringify(uri)}></video>`

function LargeImage({ f, macId }: { f: MediaFile; macId: string }) {
  const uri = useFileThumb(macId, f.path, f.mtime, 2000)
  const [area, setArea] = useState({ width: 0, height: 0 })
  return (
    <View style={{ flex: 1 }} onLayout={(e) => setArea(e.nativeEvent.layout)}>
      {uri && Platform.OS === 'android' ? (
        // ScrollView only zooms on iOS
        <WebView source={{ html: zoomPage(uri) }} originWhitelist={['*']} setDisplayZoomControls={false} accessibilityLabel={fileName(f.path)} style={{ flex: 1, backgroundColor: '#000' }} />
      ) : uri ? (
        <ScrollView maximumZoomScale={5} minimumZoomScale={1} centerContent showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
          <Image source={{ uri }} resizeMode="contain" accessibilityLabel={fileName(f.path)} accessibilityIgnoresInvertColors style={{ width: area.width, height: area.height }} />
        </ScrollView>
      ) : (
        <Centered />
      )}
    </View>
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
