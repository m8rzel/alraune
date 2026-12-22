// Artifact as a full-screen modal like in the Claude iOS app: X on the left, on the right a pill of Share and "…".
// The preview runs in a WebView (address on the Mac with a short-lived token, in demo mode finished HTML).
// In the "…" sheet: versions, comments and "Request changes" (goes as a comment to the thread or the coordinator).
// Designs: tapping a board in the overview opens it large (BoardViewer).
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, Alert, Linking, Share, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView } from 'react-native-webview'
import { router, useLocalSearchParams } from 'expo-router'
import { Ellipsis, Share as ShareIcon } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, type Artifact, type ArtifactComment, type ArtifactVersion, type Project } from '@/api/contract'
import { errorText, type ArtifactRuntime } from '@/api/transport'
import { runtimeBridgeScript } from '@/lib/artifactRuntime'
import { designOverviewScript, parseBoardMessage, type Board } from '@/lib/designBoards'
import { BoardViewer } from '@/components/BoardViewer'
import { ArtifactThumb, kindLabel } from '@/components/ArtifactThumb'
import { FormSheet } from '@/components/FormSheet'
import { FloatPill, Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetInfo, SheetList } from '@/components/Sheet'
import { Button, Display, Empty, Loading, Notice, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { t } from '@/i18n'
import { relAgo } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { fonts, useTheme } from '@/theme'

type Preview =
  | { state: 'loading' }
  | { state: 'ready'; source: { uri: string } | { html: string }; runtime: ArtifactRuntime | null }
  | { state: 'none' }
  | { state: 'error'; message: string }
type Sub = 'versions' | 'comments' | 'edit' | null

export default function ArtifactScreen() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { id, mac, project } = useLocalSearchParams<{ id: string; mac: string; project: string }>()
  const { conn } = useRemote()
  const transport = conn(mac)?.transport
  const [sheet, setSheet] = useState(false)
  const [sub, setSub] = useState<Sub>(null)
  const list = useMacData<Artifact[]>(mac, `artifacts:${project}`, (t) => t.call('artifacts.list', project), () => false)
  const projects = useMacData<Project[]>(mac, 'projects', (t) => t.call('projects.list'), () => false)
  const a = list.data?.find((x) => x.id === id)
  const pName = project === INBOX_PROJECT_ID ? t(INBOX_LABEL) : projects.data?.find((p) => p.id === project)?.name

  // Fetch the preview address; "Retry" fetches a fresh one (the token is short-lived)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; preview: Preview } | null>(null)
  const [webLoading, setWebLoading] = useState(true)
  const [webError, setWebError] = useState<string | null>(null)
  const previewKey = `${id}:${attempt}`
  // If the result does not belong to the current attempt, it is still loading
  const preview: Preview = loaded?.key === previewKey ? loaded.preview : { state: 'loading' }
  useEffect(() => {
    if (!transport || !id) return
    let alive = true
    const key = `${id}:${attempt}`
    transport
      .artifactPreview(id)
      .then(
        (p) =>
          alive &&
          setLoaded({
            key,
            preview: p ? { state: 'ready', source: 'uri' in p ? { uri: p.uri } : p, runtime: 'uri' in p ? (p.runtime ?? null) : null } : { state: 'none' },
          })
      )
      .catch((err: unknown) => alive && setLoaded({ key, preview: { state: 'error', message: errorText(err) } }))
    return () => {
      alive = false
    }
  }, [transport, id, attempt])
  const retry = () => {
    setWebLoading(true)
    setWebError(null)
    setAttempt((n) => n + 1)
  }

  // Security frame of the preview: only addresses below the preview's token path (or about:blank/data: in the demo)
  const previewUri = preview.state === 'ready' && 'uri' in preview.source ? preview.source.uri : null
  const previewPrefix = previewUri ? previewPrefixOf(previewUri) : null
  const allowedInPreview = (u: string) => (previewPrefix ? u.startsWith(previewPrefix) : !previewUri && (u === 'about:blank' || u.startsWith('data:')))
  const askOpenExternal = (u: string) => {
    if (!/^https?:\/\//i.test(u)) return
    Alert.alert(t('Open link?'), u, [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('Open in Safari'), onPress: () => void Linking.openURL(u).catch(() => {}) },
    ])
  }

  // Live parts: the page's requests go via the remote control to the Mac (read only); responses go back into the page
  const web = useRef<ComponentRef<typeof WebView>>(null)
  const runtime = preview.state === 'ready' ? preview.runtime : null
  const [boards, setBoards] = useState<{ list: Board[]; index: number | null }>({ list: [], index: null })
  const onRuntimeMessage = (data: string) => {
    let m: { __lsMobile?: unknown; id?: unknown; body?: unknown }
    try {
      m = JSON.parse(data) as typeof m
    } catch {
      return
    }
    const board = previewPrefix ? parseBoardMessage(m) : null
    if (board) return setBoards({ list: board.boards, index: board.index })
    if (!runtime || !transport) return
    if (m.__lsMobile !== 1 || typeof m.id !== 'number' || !Number.isInteger(m.id)) return
    const id = m.id
    const answer = (reply: unknown) => web.current?.injectJavaScript(`window.__lsMobileReply && window.__lsMobileReply(${id}, ${JSON.stringify(reply ?? null)}); true;`)
    transport
      .artifactCall(runtime.token, m.body)
      .then(answer)
      .catch((err: unknown) => answer({ ok: false, code: 'unavailable', message: errorText(err) }))
  }

  const share = () => {
    if (!a) return
    void Share.share({ title: a.title, message: pName
          ? t('{title} ({kind}, version {version}, project {project}) – open in Alraune on the Mac.', { title: a.title, kind: kindLabel(a.kind), version: a.version, project: pName })
          : t('{title} ({kind}, version {version}) – open in Alraune on the Mac.', { title: a.title, kind: kindLabel(a.kind), version: a.version }) }).catch(() => {})
  }
  const close = () => (router.canGoBack() ? router.back() : router.replace('/library'))

  return (
    <Screen
      scroll={false}
      header={
        <Header
          nav="close"
          onNav={close}
          right={
            <FloatPill
              items={[
                { label: t('Share'), onPress: share, icon: <ShareIcon size={18} color={c.ink} strokeWidth={1.9} /> },
                { label: t('More'), onPress: () => setSheet(true), icon: <Ellipsis size={19} color={c.ink} strokeWidth={1.9} /> },
              ]}
            />
          }
        />
      }
    >
      <View style={{ flex: 1, paddingHorizontal: 18, paddingBottom: insets.bottom + 12, gap: 14 }}>
        {list.loading && !a ? <Loading /> : null}
        {list.error ? <Notice tone="error" text={list.error} /> : null}
        {a ? (
          <View style={{ paddingTop: 8, gap: 4 }}>
            <Display size={26} lines={2}>
              {a.title}
            </Display>
            <Txt size={13.5} color={c.muted}>
              {[kindLabel(a.kind), t('Version {version}', { version: a.version }), pName, relAgo(a.createdAt)].filter(Boolean).join(' · ')}
            </Txt>
          </View>
        ) : !list.loading ? (
          <Notice tone="warn" text={t('Artifact not found.')} />
        ) : null}

        <View style={{ flex: 1, borderRadius: 20, borderWidth: 1, borderColor: c.line, backgroundColor: c.raised, overflow: 'hidden' }}>
          {preview.state === 'ready' && !webError ? (
            <WebView
              key={attempt}
              ref={web}
              source={preview.source}
              {...(preview.runtime ? { injectedJavaScriptBeforeContentLoaded: runtimeBridgeScript(preview.runtime) } : {})}
              {...(previewPrefix ? { injectedJavaScript: designOverviewScript } : {})}
              onMessage={(e) => onRuntimeMessage(e.nativeEvent.data)}
              // Everything goes through onShouldStartLoadWithRequest: with a narrow list the library opened foreign URLs itself and unasked
              originWhitelist={['*']}
              javaScriptCanOpenWindowsAutomatically={false}
              allowsLinkPreview={false}
              style={{ flex: 1, backgroundColor: c.raised }}
              containerStyle={{ backgroundColor: c.raised }}
              allowsInlineMediaPlayback
              setSupportMultipleWindows={false}
              // No onLoadStart: anchors (#…) in the page trigger it, but no onLoadEnd – the loading indicator would stay up
              onLoadEnd={() => setWebLoading(false)}
              onLoadProgress={(e) => e.nativeEvent.progress >= 1 && setWebLoading(false)}
              onError={(e) => setWebError(e.nativeEvent.description || t('The preview could not be loaded.'))}
              onHttpError={(e) => e.nativeEvent.url && allowedInPreview(e.nativeEvent.url) && e.nativeEvent.statusCode >= 400 && setWebError(t('The Mac responds with {status}.', { status: e.nativeEvent.statusCode }))}
              onShouldStartLoadWithRequest={(req) => {
                // Only the preview itself may load; outbound links at most after asking, in Safari
                if (allowedInPreview(req.url)) return true
                // Board tiles of a design are shown as srcdoc (designBoards.ts)
                if (!req.isTopFrame && req.url === 'about:srcdoc' && previewPrefix) return true
                if (req.isTopFrame) askOpenExternal(req.url)
                return false
              }}
            />
          ) : null}
          {preview.state === 'loading' || (preview.state === 'ready' && webLoading && !webError) ? (
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: c.raised }}>
              <ActivityIndicator color={c.muted} />
              <Txt size={13} color={c.muted}>
                {t('Loading preview …')}
              </Txt>
            </View>
          ) : null}
          {preview.state === 'error' || webError ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
              <Txt size={15} weight="semibold">
                {t('Preview not loaded')}
              </Txt>
              <Txt size={13} color={c.muted} style={{ textAlign: 'center' }}>
                {webError ?? (preview.state === 'error' ? preview.message : '')}
              </Txt>
              <Button title={t('Retry')} variant="sec" height={38} onPress={retry} />
            </View>
          ) : null}
          {preview.state === 'none' ? (
            <View style={{ flex: 1, padding: 8, gap: 12 }}>
              {a ? <ArtifactThumb kind={a.kind} height={200} /> : null}
              <Txt size={13} color={c.muted} style={{ textAlign: 'center', paddingHorizontal: 12 }}>
                {t('The Mac provides no preview for this artifact. Comments and “Request changes” still work.')}
              </Txt>
            </View>
          ) : null}
        </View>
      </View>

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={a?.title}>
        {a ? (
          <SheetInfo
            rows={[
              { label: t('Type'), value: kindLabel(a.kind) },
              { label: t('Version'), value: String(a.version) },
              ...(pName ? [{ label: t('Project'), value: pName }] : []),
            ]}
          />
        ) : null}
        <SheetList
          items={[
            { id: 'edit', label: t('Request changes'), subtitle: a?.threadId ? t('goes to the thread') : t('goes to the coordinator'), disabledHint: a ? undefined : t('Artifact missing') },
            { id: 'comments', label: t('Comments'), disabledHint: a ? undefined : t('Artifact missing') },
            { id: 'versions', label: t('Versions'), subtitle: a ? t('current version {version}', { version: a.version }) : null, disabledHint: a ? undefined : t('Artifact missing') },
            { id: 'reload', label: t('Reload preview') },
            { id: 'project', label: t('Open project'), disabledHint: pName ? undefined : t('unknown') },
            ...(a?.threadId ? [{ id: 'thread', label: t('Open thread') }] : []),
          ]}
          onSelect={(k) => {
            setSheet(false)
            // dismissTo closes the modal and jumps back to an already open screen instead of stacking it twice
            if (k === 'project') router.dismissTo({ pathname: '/project/[id]', params: { id: project, mac } })
            if (k === 'thread' && a?.threadId) router.dismissTo({ pathname: '/thread/[id]', params: { id: a.threadId, mac } })
            if (k === 'reload') retry()
            if (k === 'versions' || k === 'comments' || k === 'edit') afterSheet(() => setSub(k))
          }}
        />
      </BottomSheet>

      {previewPrefix ? (
        <BoardViewer
          boards={boards.list}
          index={boards.index}
          prefix={previewPrefix}
          onIndex={(i) => setBoards((b) => ({ ...b, index: i }))}
          onClose={() => setBoards((b) => ({ ...b, index: null }))}
          onReload={() => {
            setBoards({ list: [], index: null })
            retry()
          }}
        />
      ) : null}
      <VersionsSheet visible={sub === 'versions'} onClose={() => setSub(null)} macId={mac} artifactId={id} />
      <CommentsSheet visible={sub === 'comments'} onClose={() => setSub(null)} macId={mac} artifactId={id} />
      <EditSheet visible={sub === 'edit'} onClose={() => setSub(null)} macId={mac} artifact={a} />
    </Screen>
  )
}

/** Prefix of the preview: `${base}/leitstand/artifact/<token>/`; any other address loads nothing at all. */
function previewPrefixOf(uri: string): string | null {
  const m = /^(https?:\/\/[^/?#]+\/leitstand\/artifact\/[^/?#]+\/)/.exec(uri)
  return m ? m[1] : null
}

function VersionsSheet({ visible, onClose, macId, artifactId }: { visible: boolean; onClose: () => void; macId: string; artifactId: string }) {
  const { c } = useTheme()
  const versions = useMacData<ArtifactVersion[]>(macId, `versions:${artifactId}:${visible}`, (tp) => (visible ? tp.call('hub.artifacts.versions', artifactId) : Promise.resolve([])), () => false)
  const list = [...(versions.data ?? [])].sort((x, y) => y.version - x.version)
  const newest = list[0]?.version
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('Versions')}>
      {versions.loading && !list.length ? <Loading /> : null}
      {versions.error ? <Notice tone="error" text={versions.error} /> : null}
      {!versions.loading && !versions.error && !list.length ? <Empty text={t('No versions saved.')} /> : null}
      {list.map((v, i) => (
        <View key={v.id} style={{ flexDirection: 'row', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.line }}>
          <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: v.version === newest ? c.accentSoft : c.raised2, alignItems: 'center', justifyContent: 'center' }}>
            <Txt size={13} weight="semibold" color={v.version === newest ? c.link : c.text2}>{`v${v.version}`}</Txt>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt size={15} weight="medium">
              {v.summary || v.note || t('Version {version}', { version: v.version })}
            </Txt>
            {v.summary && v.note ? (
              <Txt size={13} color={c.text2}>
                {v.note}
              </Txt>
            ) : null}
            <Txt size={12.5} color={c.muted}>
              {[v.version === newest ? t('current') : null, v.author, relAgo(v.createdAt)].filter(Boolean).join(' · ')}
            </Txt>
          </View>
        </View>
      ))}
    </BottomSheet>
  )
}

/** Input row in the FormSheet: multi-line field and submit. */
function SendRow({ value, onChange, placeholder, busy, onSend, title }: { value: string; onChange: (v: string) => void; placeholder: string; busy: boolean; onSend: () => void; title: string }) {
  const { c } = useTheme()
  return (
    <View style={{ gap: 8 }}>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={c.muted}
        accessibilityLabel={placeholder}
        multiline
        style={{ minHeight: 64, maxHeight: 160, borderWidth: 1, borderColor: c.line2, borderRadius: 16, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 15, lineHeight: 21, fontFamily: fonts.regular, color: c.ink, backgroundColor: c.bg }}
      />
      <Button title={title} onPress={onSend} busy={busy} disabled={!value.trim()} style={{ borderRadius: 22 }} />
    </View>
  )
}

function deliveredText(cm: ArtifactComment): string {
  if (cm.error) return cm.error
  if (cm.deliveredTo === 'thread') return t('sent to the thread')
  if (cm.deliveredTo === 'chat') return t('sent to the coordinator')
  return t('saved')
}

function CommentsSheet({ visible, onClose, macId, artifactId }: { visible: boolean; onClose: () => void; macId: string; artifactId: string }) {
  const { c } = useTheme()
  const act = useAction()
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const comments = useMacData<ArtifactComment[]>(macId, `comments:${artifactId}:${visible}`, (tp) => (visible ? tp.call('hub.artifacts.comments', artifactId) : Promise.resolve([])), () => false)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const list = [...(comments.data ?? [])].filter((x) => !x.draft).sort((x, y) => x.createdAt.localeCompare(y.createdAt))

  const send = async () => {
    const text = body.trim()
    if (!text || !transport) return
    setBusy(true)
    const ok = await act(() => transport.call('hub.artifacts.comment', artifactId, text))
    setBusy(false)
    if (ok) {
      setBody('')
      void comments.reload()
    }
  }

  return (
    <FormSheet
      visible={visible}
      onClose={onClose}
      title={t('Comments')}
      footer={<SendRow value={body} onChange={setBody} placeholder={t('Write a comment …')} busy={busy} onSend={() => void send()} title={t('Comment')} />}
    >
      {comments.loading && !list.length ? <Loading /> : null}
      {comments.error ? <Notice tone="error" text={comments.error} /> : null}
      {!comments.loading && !comments.error && !list.length ? <Empty text={t('No comments yet. A comment goes straight to the thread or the coordinator.')} /> : null}
      {list.map((cm) => (
        <View
          key={cm.id}
          style={{ marginLeft: cm.parentId ? 18 : 0, gap: 4, padding: 12, borderRadius: 14, backgroundColor: cm.author === 'harness' ? c.raised : c.accentSoft }}
        >
          <Txt size={12} color={c.muted}>
            {[cm.author === 'harness' ? t('Reply') : t('You'), t('Version {version}', { version: cm.version }), relAgo(cm.createdAt)].join(' · ')}
          </Txt>
          <Txt size={15} selectable style={{ lineHeight: 21 }}>
            {cm.body}
          </Txt>
          {cm.author === 'user' ? (
            <Txt size={12} color={cm.error ? c.danger : c.muted}>
              {cm.resolvedAt ? (cm.resolution ? t('resolved: {resolution}', { resolution: cm.resolution }) : t('resolved')) : deliveredText(cm)}
            </Txt>
          ) : null}
        </View>
      ))}
    </FormSheet>
  )
}

function EditSheet({ visible, onClose, macId, artifact }: { visible: boolean; onClose: () => void; macId: string; artifact: Artifact | undefined }) {
  const { c } = useTheme()
  const act = useAction()
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<ArtifactComment | null>(null)

  // When reopening, reset the hint from last time
  const [wasVisible, setWasVisible] = useState(false)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (visible) setSent(null)
  }

  const send = async () => {
    const text = body.trim()
    if (!text || !transport || !artifact) return
    setBusy(true)
    const out: { c: ArtifactComment | null } = { c: null }
    const ok = await act(async () => {
      out.c = await transport.call('hub.artifacts.comment', artifact.id, text)
    })
    setBusy(false)
    if (ok && out.c) {
      setBody('')
      setSent(out.c)
    }
  }

  return (
    <FormSheet
      visible={visible}
      onClose={onClose}
      title={t('Request changes')}
      footer={
        sent ? (
          <Button title={t('Done')} variant="sec" onPress={onClose} style={{ borderRadius: 22 }} />
        ) : (
          <SendRow value={body} onChange={setBody} placeholder={t('What should change?')} busy={busy} onSend={() => void send()} title={t('Request changes')} />
        )
      }
    >
      {sent ? (
        <Notice tone={sent.error ? 'error' : 'info'} text={sent.error ? sent.error : sent.deliveredTo === 'chat' ? t('Sent to the coordinator. The new version appears here once it is ready.') : t('Sent to the thread. The new version appears here once it is ready.')} />
      ) : (
        <Txt size={13.5} color={c.muted}>
          {artifact?.threadId
            ? t('Describe the change to “{title}”. It goes as a comment to the thread that built the artifact.', { title: artifact.title })
            : artifact
              ? t('Describe the change to “{title}”. It goes as a comment to the project’s coordinator.', { title: artifact.title })
              : t('Describe the change to the artifact. It goes as a comment to the project’s coordinator.')}
        </Txt>
      )}
    </FormSheet>
  )
}
