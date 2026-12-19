// „Verbinden ⌄“ unter Einstellungen → Harnesses: je Harness Login im eigenen Terminal, Pfad zur CLI wählen, Erkennung neu prüfen.
// Leitstand meldet nie selbst an und speichert keine Tokens – es öffnet nur Terminal.app und legt den Befehl bereit.
import { useState } from 'react'
import { ChevronDown, FolderSearch, KeyRound, RefreshCw, RotateCcw, TerminalSquare } from 'lucide-react'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { act, useApi } from '../lib/api'
import { toast } from '../lib/toast'
import { CommandLine, HarnessLoginCard, useLoginRecheck } from './HarnessLoginCard'
import { MenuButton, type MenuEntry } from './Menu'
import { Button, HarnessTile, Modal } from './ui'
import { PRODUCT_NAME } from '@shared/brand'

/** Eigener CLI-Pfad je Harness: wählen (Dateidialog im Hauptprozess), entfernen, aktueller Wert. Auch im Onboarding. */
export function useBinaryPicker(onChanged: () => void) {
  const paths = useApi('harness.binaryPaths', [], (e) => e.type === 'harness.updated')
  const custom = (id: HarnessId) => paths.data?.find((p) => p.harness === id)?.custom ?? null
  const pickBinary = async (id: HarnessId) => {
    const res = await act('harness.pickBinary', id)
    if (!res) return
    paths.reload()
    onChanged()
    const h = res.find((x) => x.id === id)
    if (h?.installed) toast.success(`${HARNESS_LABELS[id]} gefunden${h.version ? ` (Version ${h.version})` : ''}`)
    else toast.error(`${HARNESS_LABELS[id]}: ${h?.detail ?? 'mit diesem Pfad nicht erkannt'}`)
  }
  const resetBinary = async (id: HarnessId) => {
    const res = await act('harness.resetBinary', id)
    if (!res) return
    paths.reload()
    onChanged()
    toast.success(`${HARNESS_LABELS[id]}: wieder automatische Suche`)
  }
  return { custom, pickBinary, resetBinary }
}

export function HarnessConnectMenu({ harnesses, onChanged }: { harnesses: HarnessInfo[]; onChanged: () => void }) {
  const [login, setLogin] = useState<HarnessId | null>(null)
  const { custom, pickBinary, resetBinary } = useBinaryPicker(onChanged)
  const recheck = async (id: HarnessId) => {
    const res = await act('harness.recheck', [id])
    if (!res) return
    onChanged()
    const h = res.list.find((x) => x.id === id)
    toast.success(`${HARNESS_LABELS[id]}: ${h?.status === 'connected' ? 'verbunden' : h?.status === 'not_logged_in' ? 'nicht angemeldet' : h?.status === 'not_installed' ? 'nicht installiert' : 'geprüft'}`)
  }

  const items = (): MenuEntry[] =>
    HARNESS_IDS.map((id) => {
      const h = harnesses.find((x) => x.id === id)
      const own = custom(id)
      return {
        label: HARNESS_LABELS[id],
        icon: <HarnessTile harness={id} size={18} />,
        hint: h?.status === 'connected' ? 'verbunden' : h?.status === 'not_logged_in' ? 'nicht angemeldet' : h?.status === 'not_installed' ? 'fehlt' : undefined,
        submenu: [
          {
            label: 'Im Terminal anmelden …',
            icon: <KeyRound size={14} />,
            disabled: h && !h.installed ? 'Erst installieren oder Pfad wählen' : false,
            onSelect: () => setLogin(id)
          },
          { label: 'Pfad zur CLI wählen …', icon: <FolderSearch size={14} />, description: own ?? 'automatisch im PATH gesucht', onSelect: () => void pickBinary(id) },
          ...(own ? [{ label: 'Eigenen Pfad entfernen', icon: <RotateCcw size={14} />, onSelect: () => void resetBinary(id) } as MenuEntry] : []),
          { label: 'Erkennung neu prüfen', icon: <RefreshCw size={14} />, onSelect: () => void recheck(id) }
        ]
      }
    })

  return (
    <>
      <MenuButton items={items} label="Verbinden" placement="bottom-end" width={260} className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] bg-ink px-3.5 text-[13px] font-medium text-surface hover:opacity-90">
        Verbinden <ChevronDown size={13} />
      </MenuButton>
      {login && <HarnessLoginDialog id={login} info={harnesses.find((h) => h.id === login)} onClose={() => setLogin(null)} />}
    </>
  )
}

function HarnessLoginDialog({ id, info, onClose }: { id: HarnessId; info: HarnessInfo | undefined; onClose: () => void }) {
  const hint = useApi('harness.loginCommand', [id])
  const [opened, setOpened] = useState(false)
  const loggedIn = info?.status === 'connected' && info.loggedIn !== false
  useLoginRecheck(loggedIn ? [] : [id])
  const openTerminal = async () => {
    const res = await act('harness.openLoginTerminal', id)
    if (!res) return
    setOpened(true)
    if (res.opened) toast.success('Terminal geöffnet – Befehl liegt in der Zwischenablage')
    else toast.error('Terminal ließ sich nicht öffnen – Befehl liegt in der Zwischenablage')
  }
  return (
    <Modal
      title={`${HARNESS_LABELS[id]} verbinden`}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Schließen
          </Button>
          <Button variant="primary" onClick={openTerminal} data-testid="harness-open-terminal">
            <TerminalSquare size={13} /> Terminal öffnen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="harness-login-dialog">
        {loggedIn ? (
          <>
            <span className="text-[13px] leading-normal text-text2">
              {HARNESS_LABELS[id]} ist bereits angemeldet{info?.plan ? ` (${info.plan})` : ''}. Zum Wechseln des Kontos diesen Befehl im eigenen Terminal ausführen:
            </span>
            {hint.data && <CommandLine command={hint.data.command} />}
          </>
        ) : (
          hint.data && <HarnessLoginCard hint={{ ...hint.data, optional: false }} />
        )}
        <span className="text-xs leading-normal text-muted">
          „Terminal öffnen“ startet Terminal.app und legt den Befehl in die Zwischenablage – einfügen, Enter, im Browser bestätigen. {PRODUCT_NAME} führt den Login nicht selbst aus und speichert keine Zugangsdaten.
          {opened && !loggedIn ? ` Sobald der Login fertig ist, erkennt ${PRODUCT_NAME} das von allein.` : ''}
        </span>
      </div>
    </Modal>
  )
}
