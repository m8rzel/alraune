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
import { EXPIRY_SELECT, LinkRow, isUnshareable, usePieceHull } from './ShareDialog'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { canCreateLinks, expiryDays, linkIsFor, type ExpiryChoice } from './shareModel'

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
        aria-label="Lese-Link"
        title="Lese-Link: nur dieses Stück, ohne Konto lesbar"
        className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
        onClick={() => setOpen(true)}
      >
        <Link2 size={15} strokeWidth={1.8} className="flex-none" />
        <span className="hidden @[620px]:inline">Link</span>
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
    <Modal title={`Lese-Link für „${title}“`} onClose={close} width={560}>
      <div className="@container flex flex-col gap-4 pb-1">
        {!sync.loaded ? (
          <Spinner />
        ) : !sync.ready ? (
          <NeedsSetup what="Lese-Links" />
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
  // „Skripte ausführen“: Seiten ohne Live-Daten und Boards laufen im Link wie in der App (abgeschottet, ohne Netz)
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
      ? 'Als Gast kannst du keine Lese-Links anlegen.'
      : 'Lese-Links dürfen nur Personen anlegen, die das Projekt verwalten.'
    : restricted
      ? 'Für dieses Artefakt hast du nur eingeschränkte Rechte – Lese-Links kann hier nur anlegen, wer es bearbeiten darf.'
      : i && !i.type
        ? i.reason
        : null
  const passwordTooShort = password.length > 0 && password.length < 8
  // Die Option betrifft Seiten mit Skripten ohne Live-Laufzeit und Designs (Boards); Live-Seiten bleiben beim Stand
  const scriptable = i?.type === 'design' || (i?.type === 'html' && i.live && !runtime)
  return (
    <>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Der Link zeigt nur dieses Stück – nichts sonst aus dem Projekt. Wer die Adresse hat, kann ihn lesen, ohne Konto. Es ist eine Momentaufnahme: Sie bleibt, wie sie ist, bis du
        sie aktualisierst oder der Link der neuesten Version folgt.
      </span>
      {i?.live && (
        <span className="rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          {runtime
            ? 'Live-Seite: In den Link kommt der Stand, den die geöffnete Vorschau gerade zeigt – mit den Daten, die sie aus deinen Connectors geladen hat. Prüfe vorher, ob alles davon nach außen darf. Ohne geöffnete Vorschau zeigt der Link nur den Aufbau der Seite ohne Daten.'
            : scripts
              ? 'Diese Seite hat Skripte. Im Link laufen sie wie in der App – abgeschottet und ohne Netz: Rechner, Schalter und Ähnliches funktionieren, Daten von außen lädt die Seite nicht.'
              : 'Diese Seite baut sich mit Skripten auf. Der Link zeigt den fertig gerenderten Stand ohne Skripte – interaktive Teile laufen dort nicht.'}
        </span>
      )}
      {links.length > 0 && (
        <div className="flex flex-col gap-2">
          {links.map((l) => (
            <LinkRow key={l.id} l={l} capture={capture} onRefreshed={(n) => setFresh({ ...fresh, [n.id]: n })} onDeleted={() => share.reload()} />
          ))}
          <span className="text-[12px] text-muted">Links von anderen Geräten stehen im Teilen-Dialog des Projekts.</span>
        </div>
      )}
      {blocked ? (
        <span className="text-[12.5px] leading-relaxed text-text2">{blocked}</span>
      ) : (
        <div className="flex flex-col gap-2.5">
          {links.length > 0 && <span className="pt-1 text-[13px] font-medium text-text2">Weiteren Link anlegen</span>}
          <div className="flex flex-col gap-1">
            <input
              type="password"
              autoComplete="new-password"
              className={cx(inputCls, 'h-8 @[480px]:max-w-[320px]')}
              placeholder="Passwort festlegen (optional)"
              aria-label="Passwort für den Link (optional)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <span className={cx('text-[12px]', passwordTooShort ? 'text-danger' : 'text-muted')}>
              {passwordTooShort ? 'Mindestens 8 Zeichen.' : 'Mit Passwort reicht die Adresse allein nicht. Das Passwort getrennt weitergeben.'}
            </span>
          </div>
          {scriptable && (
            <label className="flex items-start gap-2 text-[13px] text-text2">
              <Checkbox checked={scripts} onChange={setScripts} label="Skripte ausführen" testId="link-scripts" />
              <span className="leading-snug">
                Skripte ausführen
                <span className="block text-[12px] text-muted">Interaktive Teile laufen im Link wie in der App – ohne Netz und ohne Zugriff auf die Seite außen herum.</span>
              </span>
            </label>
          )}
          <label className="flex items-start gap-2 text-[13px] text-text2">
            <Checkbox checked={follow} onChange={setFollow} label="Link folgt der neuesten Version" testId="link-follow" />
            <span className="leading-snug">
              Link folgt der neuesten Version
              <span className="block text-[12px] text-muted">
                {runtime
                  ? 'Dieses Gerät aktualisiert ihn, solange die Vorschau offen ist – höchstens alle 15 Minuten und nur, wenn sich etwas geändert hat. Damit gehen auch neue Daten aus deinen Connectors nach außen.'
                  : 'Dieses Gerät lädt bei jeder neuen Version den neuen Stand unter derselben Adresse hoch.'}
              </span>
            </span>
          </label>
          <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
            <Select label="Ablauf des Links" value={expiry} onChange={setExpiry} options={EXPIRY_SELECT} className="@[480px]:max-w-[240px]" />
            <Button
              variant="primary"
              disabled={busy || passwordTooShort}
              className="self-start @[480px]:self-auto"
              onClick={async () => {
                setBusy(true)
                const rendered = capture ? await capture() : null
                // Live-Seiten nehmen immer den erfassten Stand; die Option gilt nur für Seiten ohne Live-Daten und Boards
                if (runtime && !rendered) toast.info('Keine geöffnete Vorschau – der Link zeigt die Seite ohne Live-Daten')
                const r = await call('share.linkCreate', projectId, expiryDays(expiry), target, password || null, { follow, rendered, scripts })
                setBusy(false)
                if (!r) return
                setPassword('')
                setFresh({ ...fresh, [r.id]: r })
                if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success('Lese-Link angelegt und kopiert'))
                share.reload()
              }}
            >
              {busy ? <Spinner /> : <Link2 size={14} />} Link anlegen und kopieren
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
