// „Verbinden ⌄“ unter Einstellungen → Harnesses: je Harness Login im eigenen Terminal, Pfad zur CLI wählen, Erkennung neu prüfen.
// Leitstand meldet nie selbst an und speichert keine Tokens – es öffnet nur Terminal.app und legt den Befehl bereit.
import { useState } from 'react'
import { t } from '@shared/i18n'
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
    if (h?.installed) toast.success(h.version ? t('{harness} found (version {version})', { harness: HARNESS_LABELS[id], version: h.version }) : t('{harness} found', { harness: HARNESS_LABELS[id] }))
    else toast.error(`${HARNESS_LABELS[id]}: ${h?.detail ?? t('not recognized at this path')}`)
  }
  const resetBinary = async (id: HarnessId) => {
    const res = await act('harness.resetBinary', id)
    if (!res) return
    paths.reload()
    onChanged()
    toast.success(t('{harness}: automatic search again', { harness: HARNESS_LABELS[id] }))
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
    toast.success(`${HARNESS_LABELS[id]}: ${h?.status === 'connected' ? t('connected') : h?.status === 'not_logged_in' ? t('not signed in') : h?.status === 'not_installed' ? t('not installed') : t('checked')}`)
  }

  const items = (): MenuEntry[] =>
    HARNESS_IDS.map((id) => {
      const h = harnesses.find((x) => x.id === id)
      const own = custom(id)
      return {
        label: HARNESS_LABELS[id],
        icon: <HarnessTile harness={id} size={18} />,
        hint: h?.status === 'connected' ? t('connected') : h?.status === 'not_logged_in' ? t('not signed in') : h?.status === 'not_installed' ? t('missing') : undefined,
        submenu: [
          {
            label: t('Sign in in Terminal …'),
            icon: <KeyRound size={14} />,
            disabled: h && !h.installed ? t('Install first or choose a path') : false,
            onSelect: () => setLogin(id)
          },
          { label: t('Choose CLI path …'), icon: <FolderSearch size={14} />, description: own ?? t('searched automatically in PATH'), onSelect: () => void pickBinary(id) },
          ...(own ? [{ label: t('Remove custom path'), icon: <RotateCcw size={14} />, onSelect: () => void resetBinary(id) } as MenuEntry] : []),
          { label: t('Check detection again'), icon: <RefreshCw size={14} />, onSelect: () => void recheck(id) }
        ]
      }
    })

  return (
    <>
      <MenuButton items={items} label={t('Connect')} placement="bottom-end" width={260} className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] bg-ink px-3.5 text-[13px] font-medium text-surface hover:opacity-90">
        {t('Connect')} <ChevronDown size={13} />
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
    if (res.opened) toast.success(t('Terminal opened – the command is on the clipboard'))
    else toast.error(t('Terminal couldn’t be opened – the command is on the clipboard'))
  }
  return (
    <Modal
      title={t('Connect {harness}', { harness: HARNESS_LABELS[id] })}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Close')}
          </Button>
          <Button variant="primary" onClick={openTerminal} data-testid="harness-open-terminal">
            <TerminalSquare size={13} /> {t('Open Terminal')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1" data-testid="harness-login-dialog">
        {loggedIn ? (
          <>
            <span className="text-[13px] leading-normal text-text2">
              {info?.plan
                ? t('{harness} is already signed in ({plan}). To switch accounts, run this command in your own terminal:', { harness: HARNESS_LABELS[id], plan: info.plan })
                : t('{harness} is already signed in. To switch accounts, run this command in your own terminal:', { harness: HARNESS_LABELS[id] })}
            </span>
            {hint.data && <CommandLine command={hint.data.command} />}
          </>
        ) : (
          hint.data && <HarnessLoginCard hint={{ ...hint.data, optional: false }} />
        )}
        <span className="text-xs leading-normal text-muted">
          {t('“Open Terminal” starts Terminal.app and puts the command on the clipboard – paste, press Enter, confirm in the browser. {product} doesn’t sign in itself and doesn’t store any credentials.', { product: PRODUCT_NAME })}
          {opened && !loggedIn ? t(' As soon as the login is done, {product} notices on its own.', { product: PRODUCT_NAME }) : ''}
        </span>
      </div>
    </Modal>
  )
}
