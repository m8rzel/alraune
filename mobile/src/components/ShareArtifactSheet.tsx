// Share an artifact: a read link, or a file in one of the formats the Mac offers for it. The Mac builds the file or the
// link, then the share sheet of the phone opens ("Save to Files", AirDrop, messages …).
import { useEffect, useRef, useState } from 'react'
import { Platform, Share } from 'react-native'
import { errorText, RemoteCallError } from '@/api/transport'
import type { Artifact, ArtifactShareOptions } from '@/api/contract'
import { afterSheet } from '@/lib/afterSheet'
import { fetchArtifactFile, shareFile } from '@/lib/mediaFile'
import { useAction } from '@/lib/useAction'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { t } from '@/i18n'
import { BottomSheet, SheetList, type SheetItem } from './Sheet'
import { Loading, Notice, Txt } from './ui'

const LINK = 'link'

/** `version`: an older version on screen, otherwise null. Files come from it, a link always shows the current one. */
export function ShareArtifactSheet({ visible, onClose, macId, artifact, version }: { visible: boolean; onClose: () => void; macId: string; artifact: Artifact | undefined; version: number | null }) {
  const { c } = useTheme()
  const act = useAction()
  const { conn } = useRemote()
  const transport = conn(macId)?.transport
  const id = artifact?.id
  const [loaded, setLoaded] = useState<{ options?: ArtifactShareOptions; error?: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  /** Closing the sheet gives up on the running request: its result must not open anything later */
  const job = useRef(0)

  useEffect(() => {
    if (!visible || !transport || !id) return
    let alive = true
    transport.call('remote.artifact.options', id).then(
      (options) => alive && setLoaded({ options }),
      (err: unknown) => alive && setLoaded({ error: err instanceof RemoteCallError && err.status === 403 ? t('Alraune on this Mac is too old for this. Update it there, then try again.') : errorText(err) })
    )
    return () => {
      alive = false
      setLoaded(null)
    }
  }, [visible, transport, id, attempt])

  const close = () => {
    job.current += 1
    setBusy(null)
    onClose()
  }

  const pick = async (what: string) => {
    if (!transport || !id || busy) return
    const mine = ++job.current
    setBusy(what)
    let open: (() => Promise<unknown>) | null = null
    try {
      if (what === LINK) {
        const { url } = await transport.call('remote.artifact.link', id)
        open = () => Share.share(Platform.OS === 'android' ? { message: url } : { url })
      } else {
        const uri = await fetchArtifactFile(transport, id, what, version)
        open = () => shareFile(uri)
      }
    } catch (err) {
      if (mine === job.current) void act(() => Promise.reject(err))
    }
    if (mine !== job.current) return
    setBusy(null)
    if (!open) return
    const show = open
    onClose()
    afterSheet(() => void act(show))
  }

  const o = loaded?.options
  const row = (item: SheetItem): SheetItem => ({ ...item, busy: busy === item.id, inactive: !!busy })
  const formats = (o?.formats ?? []).filter((f) => version === null || f.format !== 'original')
  return (
    <BottomSheet visible={visible} onClose={close} title={t('Share')}>
      {!loaded ? <Loading /> : null}
      {loaded?.error ? <Notice tone="error" text={loaded.error} action={t('Retry')} onAction={() => { setLoaded(null); setAttempt((n) => n + 1) }} /> : null}
      {o ? <SheetList items={[row({ id: LINK, label: t('Share link'), subtitle: busy === LINK ? t('The Mac is creating the link …') : linkHint(o.link, version), disabledHint: o.link.blocked ?? undefined })]} onSelect={(k) => void pick(k)} /> : null}
      {formats.length ? (
        <>
          <Txt size={13} weight="semibold" color={c.muted} style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 4 }}>
            {version === null ? t('Save or send as a file') : t('Save or send version {version} as a file', { version })}
          </Txt>
          <SheetList items={formats.map((f) => row({ id: f.format, label: f.label, subtitle: busy === f.format ? t('The Mac is preparing the file …') : f.description }))} onSelect={(k) => void pick(k)} />
        </>
      ) : null}
    </BottomSheet>
  )
}

function linkHint(link: ArtifactShareOptions['link'], version: number | null): string {
  if (link.external) return t('The address of this link')
  const parts = [t('Anyone with the link can view it without an account, for {days} days.', { days: link.days })]
  if (version !== null) parts.push(t('It shows the current version.'))
  if (link.live) parts.push(t('Live data is not included.'))
  return parts.join(' ')
}
