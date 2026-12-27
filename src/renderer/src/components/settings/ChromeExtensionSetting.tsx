// Settings › Permissions › Browser for tests › Chrome extension: optional extension for watching in Chrome
// (side panel with history per thread, stop button, tab group). Connection via Native Messaging
// (src/main/browser/extension-bridge.ts); set up only on click.
import { useEffect, useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import { act, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Button } from '../ui'
import { t } from '@shared/i18n'

export function ChromeExtensionSetting({ chromeInstalled }: { chromeInstalled: boolean }) {
  const s = useApi('browser.extensionStatus', [])
  const [busy, setBusy] = useState(false)
  const { reload } = s
  // When the extension connects, that should become visible without reopening
  useEffect(() => {
    const timer = setInterval(reload, 3000)
    return () => clearInterval(timer)
  }, [reload])
  const st = s.data
  const install = async () => {
    setBusy(true)
    const r = await act('browser.installExtensionHost')
    setBusy(false)
    if (r !== undefined) {
      toast.success(t('Connection set up. Restart Chrome once if the extension was already loaded.'))
      reload()
    }
  }
  // Chrome doesn't always open chrome:// addresses from outside: also copy the address to the clipboard
  const openExtensions = async () => {
    const opened = await act('browser.openChromeExtensions')
    try {
      await navigator.clipboard.writeText('chrome://extensions')
      toast.info(
        opened
          ? t('Chrome opened. If the extensions page does not appear: chrome://extensions is copied, paste it into the address bar.')
          : t('chrome://extensions is copied – paste it into the address bar in Chrome.')
      )
    } catch {
      toast.info(t('Please open in Chrome: {url}', { url: 'chrome://extensions' }))
    }
  }
  const status = !st
    ? '…'
    : st.connected
      ? st.extensionVersion
        ? t('Connected (version {version})', { version: st.extensionVersion })
        : t('Connected')
      : st.hostInstalled
        ? t('Set up, extension not connected')
        : t('Not set up')
  const dot = st?.connected ? 'bg-run' : st?.hostInstalled ? 'bg-warn' : 'bg-faint'
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug" data-testid="chrome-extension-setting">
      <span className="flex items-center gap-2">
        <span className="text-[13.5px] font-medium">{t('Chrome extension')}</span>
        <span className="ml-auto inline-flex items-center gap-1.5 text-muted" data-testid="chrome-extension-status">
          <span className={`size-[7px] rounded-full ${dot}`} />
          {status}
        </span>
      </span>
      <span className="text-muted">
        {t(
          'Optional. Shows a sidebar in Chrome with every step of the agents, screenshots, a stop button and a field for messages to the thread; agent tabs go into the blue tab group “{product}”. In “My Chrome” {product} controls its tabs through the extension, so Chrome does not ask on every connection. {product} draws the cursor and status bar itself.',
          { product: PRODUCT_NAME }
        )}
      </span>
      <ol className="ml-4 list-decimal text-muted">
        <li>{t('Click “Set up connection” (creates a small connection file for Chrome, only for this extension).')}</li>
        <li>{t('In Chrome open chrome://extensions and turn on developer mode at the top right.')}</li>
        <li>{t('“Load unpacked” and choose the folder that “Show folder in Finder” opens.')}</li>
      </ol>
      {st?.extensionReload && (
        <span className="rounded-[7px] bg-warn/10 px-2.5 py-2 text-ink" role="status" data-testid="chrome-extension-reload">
          {st.extensionReload.reason === 'other-folder'
            ? t('Chrome still uses the extension from the old folder ({folder}).', { folder: st.extensionReload.from })
            : t('Chrome still uses an older version of the extension.')}{' '}
          {t('In chrome://extensions remove the Alraune extension and choose the folder below again via “Load unpacked”.')}
        </span>
      )}
      {st?.extensionDir && (
        <span className="break-all font-mono text-[11.5px] text-faint" data-testid="chrome-extension-dir">
          {st.extensionDir}
        </span>
      )}
      <span className="text-faint">
        {t(
          'Works the same in Chrome Beta/Canary, Chromium, Edge, Brave, Vivaldi and Arc: load the extension from the same folder there. The connection keeps itself up to date after updates; Chrome picks up a new version of the extension with “Reload” on chrome://extensions.'
        )}
      </span>
      <span className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void install()} disabled={busy}>
          {st?.hostInstalled ? t('Set up connection again') : t('Set up connection')}
        </Button>
        <Button size="sm" onClick={() => void act('browser.revealExtension')} disabled={!st?.extensionDir}>
          {t('Show folder in Finder')}
        </Button>
        <Button size="sm" onClick={() => void openExtensions()} disabled={!chromeInstalled}>
          {t('Open {url}', { url: 'chrome://extensions' })}
        </Button>
      </span>
    </div>
  )
}
