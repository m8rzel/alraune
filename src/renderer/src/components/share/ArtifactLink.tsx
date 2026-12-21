// Lese-Link für genau ein Artefakt oder Doc, direkt aus dessen Kopf: Knopf „Link“ öffnet einen kleinen Dialog –
// Ablauf, optional Passwort, „Link folgt der neuesten Version“; anlegen kopiert die Adresse. Darunter die Links dieses
// Geräts für dieses Stück (kopieren, aktualisieren, löschen). Ohne Projekt hängt der Link an der eigenen Hülle des Stücks
// (sync/pieces.ts), ohne Verschieben-Frage. Live-Seiten: Stand aus der geöffneten Vorschau (captureRendered).
import { useEffect, useState } from 'react'
import { Link2 } from 'lucide-react'
import type { LinkTarget, ShareLink } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Checkbox, Select } from '../controls'
import { captureRendered } from '../hub/ArtifactRuntime'
import { Button, Modal, Spinner, inputCls } from '../ui'
import { NeedsSetup } from './parts'
import { LinkRow, expirySelect, isUnshareable, usePieceHull } from './ShareDialog'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { canCreateLinks, expiryDays, linkIsFor, type ExpiryChoice } from './shareModel'
import { t } from '@shared/i18n'

export function ArtifactLinkButton({
  projectId,
  target,
  title,
  open: openOutside,
  onOpenChange
}: {
  projectId: string | null
  target: LinkTarget
  title: string
  /** von außen gesteuert (Menüpunkt „Lese-Link kopieren“) */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [openInside, setOpenInside] = useState(false)
  const open = openOutside ?? openInside
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOpenInside(v))
  if (!projectId) return null
  return (
    <>
      <button
        type="button"
        aria-label={t('Read link')}
        title={t('Read link: only this piece, readable without an account')}
        className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
        onClick={() => setOpen(true)}
      >
        <Link2 size={15} strokeWidth={1.8} className="flex-none" />
        <span className="hidden @[620px]:inline">{t('Link')}</span>
      </button>
      {open && <ArtifactLinkDialog projectId={projectId} target={target} title={title} onClose={() => setOpen(false)} />}
    </>
  )
}

export function ArtifactLinkDialog({ projectId, target, title, onClose }: { projectId: string | null; target: LinkTarget; title: string; onClose: () => void }) {
  const sync = useSyncReady()
  const hulls = usePieceHull()
  // Ohne Projekt: der Link hängt an der eigenen Hülle des Stücks (wird beim Schließen aufgelöst, falls kein Link entstand)
  const [origin] = useState(projectId)
  const loose = isUnshareable(origin)
  const [hull, setHull] = useState<string | null>(null)
  useEffect(() => {
    if (!loose || !sync.ready || hull) return
    void hulls.start({ kind: target.kind === 'doc' ? 'doc' : 'artifact', itemId: target.id, title }).then((h) => h && setHull(h))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loose, sync.ready])
  const pid = loose ? hull : origin
  const close = () => {
    hulls.release()
    onClose()
  }
  return (
    <Modal title={t('Read link for “{title}”', { title })} onClose={close} width={560}>
      <div className="@container flex flex-col gap-4 pb-1">
        {!sync.loaded ? (
          <Spinner />
        ) : !sync.ready ? (
          <NeedsSetup what={t('Read links')} />
        ) : pid ? (
          <LinkBody projectId={pid} target={target} />
        ) : (
          <Spinner />
        )}
      </div>
    </Modal>
  )
}

function LinkBody({ projectId, target }: { projectId: string; target: LinkTarget }) {
  const call = useShareAct()
  const share = useApi('share.get', [projectId], onShareEvent)
  const info = useApi('share.artifactLinkInfo', target.kind === 'artifact' ? [target.id] : null)
  // Rechte je Artefakt bzw. Doc (Stand des letzten Abgleichs): eingeschränkt → kein Link
  const access = useApi('share.artifactAccess', [projectId, target.kind === 'doc' ? `doc:${target.id}` : `design:${target.id}`])
  const [expiry, setExpiry] = useState<ExpiryChoice>('7')
  const [password, setPassword] = useState('')
  const [follow, setFollow] = useState(false)
  // „Skripte ausführen“: Seiten ohne Live-Daten und Boards laufen im Link wie in der App (abgeschottet)
  const [scripts, setScripts] = useState(true)
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState<Record<string, ShareLink>>({})
  const d = share.data ?? null
  if (share.error && !d) return <span className="text-[13.5px] text-text2">{share.error}</span>
  if (!d || (target.kind === 'artifact' && !info.data && !info.error)) return <Spinner />
  const i = info.data ?? null
  const runtime = !!i?.runtime
  const capture = runtime ? () => captureRendered(target.id) : undefined
  const links = d.links.filter((l) => linkIsFor(l, target)).map((l) => fresh[l.id] ?? l)
  const restricted = access.data?.restricted ?? null
  const blocked = !canCreateLinks(d.myRole)
    ? d.myRole === 'guest'
      ? t('As a guest you cannot create read links.')
      : t('Only people who manage the project can create read links.')
    : restricted
      ? t('You only have restricted rights for this artifact – only those who may edit it can create read links here.')
      : i && !i.type
        ? i.reason
        : null
  const passwordTooShort = password.length > 0 && password.length < 8
  // Die Option betrifft Seiten mit Skripten ohne Live-Laufzeit und Designs (Boards); Live-Seiten bleiben beim Stand
  const scriptable = i?.type === 'design' || (i?.type === 'html' && i.live && !runtime)
  return (
    <>
      <span className="text-[12.5px] leading-relaxed text-muted">
        {t(
          'The link shows only this piece – nothing else from the project. Anyone with the address can read it without an account. It is a snapshot: it stays as it is until you update it or the link follows the latest version.'
        )}
      </span>
      {i?.live && (
        <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          {runtime
            ? t('Live page: the link gets the state the open preview is showing right now – with the data it loaded from your connectors. Check first whether all of it may go outside. Without an open preview the link only shows the page’s structure without data.')
            : scripts
              ? t('This page has scripts. In the link they run like in the app – sandboxed, but with libraries and fonts from the web: calculators, toggles, 3D and animations work.')
              : t('This page builds itself with scripts. The link shows the fully rendered state without scripts – interactive parts do not run there.')}
        </span>
      )}
      {links.length > 0 && (
        <div className="flex flex-col gap-2">
          {links.map((l) => (
            <LinkRow key={l.id} l={l} capture={capture} onRefreshed={(n) => setFresh({ ...fresh, [n.id]: n })} onDeleted={() => share.reload()} />
          ))}
          <span className="text-[12px] text-muted">{t('Links from other devices are in the project’s share dialog.')}</span>
        </div>
      )}
      {blocked ? (
        <span className="text-[12.5px] leading-relaxed text-text2">{blocked}</span>
      ) : (
        <div className="flex flex-col gap-2.5">
          {links.length > 0 && <span className="pt-1 text-[13px] font-medium text-text2">{t('Create another link')}</span>}
          <div className="flex flex-col gap-1">
            <input
              type="password"
              autoComplete="new-password"
              className={cx(inputCls, 'h-8 @[480px]:max-w-[320px]')}
              placeholder={t('Set a password (optional)')}
              aria-label={t('Password for the link (optional)')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className={cx('text-[12px]', passwordTooShort ? 'text-danger' : 'text-muted')}>
              {passwordTooShort ? t('At least 8 characters.') : t('With a password the address alone is not enough. Pass on the password separately.')}
            </span>
          </div>
          {scriptable && (
            <label className="flex items-start gap-2 text-[13px] text-text2">
              <Checkbox checked={scripts} onChange={setScripts} label={t('Run scripts')} testId="link-scripts" />
              <span className="leading-snug">
                {t('Run scripts')}
                <span className="block text-[12px] text-muted">{t('Interactive parts run in the link like in the app – without access to the page around them.')}</span>
              </span>
            </label>
          )}
          <label className="flex items-start gap-2 text-[13px] text-text2">
            <Checkbox checked={follow} onChange={setFollow} label={t('Link follows the latest version')} testId="link-follow" />
            <span className="leading-snug">
              {t('Link follows the latest version')}
              <span className="block text-[12px] text-muted">
                {runtime
                  ? t('This device updates it while the preview is open – at most every 15 minutes and only when something changed. New data from your connectors then goes outside too.')
                  : t('This device uploads the new state to the same address with every new version.')}
              </span>
            </span>
          </label>
          <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
            <Select label={t('Link expiry')} value={expiry} onChange={setExpiry} options={expirySelect()} className="@[480px]:max-w-[240px]" />
            <Button
              variant="primary"
              disabled={busy || passwordTooShort}
              className="self-start @[480px]:self-auto"
              onClick={async () => {
                setBusy(true)
                const rendered = capture ? await capture() : null
                // Live-Seiten nehmen immer den erfassten Stand; die Option gilt nur für Seiten ohne Live-Daten und Boards
                if (runtime && !rendered) toast.info(t('No open preview – the link shows the page without live data'))
                const r = await call('share.linkCreate', projectId, expiryDays(expiry), target, password || null, { follow, rendered, scripts })
                setBusy(false)
                if (!r) return
                setPassword('')
                setFresh({ ...fresh, [r.id]: r })
                if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success(t('Read link created and copied')))
                share.reload()
              }}
            >
              {busy ? <Spinner /> : <Link2 size={14} />} {t('Create and copy link')}
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
