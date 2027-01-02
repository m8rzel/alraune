// "Set up with agent": starts a chat whose agent creates the app or key at the provider in the browser and enters it here.
import { useState } from 'react'
import { Bot } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { BrowserEngine } from '@shared/browser-engine'
import type { ConnectorSetupInput } from '@shared/connector-setup'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Radio, RadioGroup } from '../controls'
import { Button, Modal, Spinner } from '../ui'
import { useShare } from './OtherDevices'

export type AgentSetupTarget = Omit<ConnectorSetupInput, 'browser'>

export function AgentSetupButton({ onClick, disabled, title }: { onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <Button size="sm" onClick={onClick} disabled={disabled} title={title ?? t('An agent creates what is needed at the provider and enters it here')}>
      <Bot size={13} /> {t('Set up with agent')}
    </Button>
  )
}

export function AgentSetupDialog({ target, title, onClose }: { target: AgentSetupTarget; title: string; onClose: () => void }) {
  const s = useStore()
  const info = useApi('browser.engine', [])
  const ext = useApi('browser.extensionStatus', [])
  const last = useApi('hub.connectors.setupBrowser', [])
  const [picked, setPicked] = useState<BrowserEngine | null>(null)
  const [busy, setBusy] = useState(false)
  // Only when the chat adds the connector, not when it repairs one
  const share = useShare(target.share)
  const ready = !!info.data && !last.loading
  const chrome = info.data?.chromeInstalled ?? false
  const testChrome = info.data?.testChrome.state !== 'unsupported'
  const usable = (e: BrowserEngine | null | undefined) => e === 'builtin' || (e === 'chrome-user' && chrome) || (e === 'chrome-profile' && testChrome)
  // Providers know the user in their own Chrome, so that is the suggestion
  const fallback: BrowserEngine = chrome ? 'chrome-user' : testChrome ? 'chrome-profile' : 'builtin'
  const browser = picked ?? (usable(last.data) ? last.data! : fallback)
  const options: [BrowserEngine, string, string][] = [
    ['chrome-user', t('My Chrome'), chrome ? t('You are already signed in to most providers there. The agent works in its own tab.') : t('(Google Chrome not found)')],
    ['chrome-profile', t('Chrome with {product} profile', { product: PRODUCT_NAME }), t('Separate from your Chrome. You sign in to the provider there once.')],
    ['builtin', t('Built-in'), t('Some providers, such as Google, do not allow signing in there.')]
  ]
  const start = async () => {
    setBusy(true)
    const th = await act('hub.connectors.setupWithAgent', { ...target, browser, share: !!target.catalog && share.on })
    setBusy(false)
    if (!th) return
    onClose()
    s.openThread(th.projectId, th.id, th.title)
  }
  const openInspect = async () => {
    if (!(await act('browser.openChromeInspect'))) toast.info(t('Please open in Chrome: {url}', { url: 'chrome://inspect/#remote-debugging' }))
  }
  return (
    <Modal
      title={t('Set up “{name}” with an agent', { name: title })}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !ready} onClick={() => void start()}>
            {busy ? <Spinner /> : <Bot size={14} />} {t('Start chat')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[13.5px] leading-normal text-text2">
          {t('In a new chat, an agent opens the provider’s site, creates the app or key there and enters it in {product}. You sign in yourself, and depending on your permissions it asks before opening a new website or submitting a form.', { product: PRODUCT_NAME })}
        </p>
        <RadioGroup label={t('Browser')} className="flex flex-col gap-2">
          {options.map(([id, label, hint]) => (
            <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', usable(id) ? 'cursor-pointer' : 'text-muted')}>
              <Radio checked={browser === id} onSelect={() => usable(id) && setPicked(id)} label={label} className="mt-0.5" />
              <span className="flex min-w-0 flex-col">
                <span>{label}</span>
                <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
        {target.catalog && share.box}
        {browser === 'chrome-user' && !ext.data?.canControl && (
          <p className="m-0 text-xs leading-normal text-muted">
            {t('Chrome has to allow this once (Chrome 144 or newer): turn on “Remote debugging” there.')}{' '}
            <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={() => void openInspect()}>
              {t('Open in Chrome')}
            </button>
          </p>
        )}
        <p className="m-0 text-xs leading-normal text-muted">{t('Keys the agent reads on a page are hidden from it as far as {product} recognizes them, and stored encrypted on this device.', { product: PRODUCT_NAME })}</p>
      </div>
    </Modal>
  )
}
