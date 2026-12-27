// Settings › Permissions › Browser for tests: which browser operates the agents' browser tools.
// Built in (default), a separate test Chrome with an Alraune profile (Chrome for Testing, separate from the user's Chrome)
// or the user's running Chrome. Projects with
// "Network: deny" always use the built-in browser (src/main/browser/router.ts).
import { useEffect, useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import { CHROME_INSPECT_URL as INSPECT_URL, TEST_CHROME_IDLE_CHOICES, type BrowserEngine, type TestChromeStatus } from '@shared/browser-engine'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Checkbox, Radio, RadioGroup, Select } from '../controls'
import { Button } from '../ui'
import { ChromeExtensionSetting } from './ChromeExtensionSetting'
import { t } from '@shared/i18n'

const options = (): [BrowserEngine, string, string][] => {
  const product = PRODUCT_NAME
  return [
    ['builtin', t('Built-in'), t('A separate {product} window per thread, apart from your other browsers. Sign-ins only apply there.', { product })],
    [
      'chrome-profile',
      t('Chrome with {product} profile', { product }),
      t(
        'Your own test Chrome, separate from your Chrome: {product} downloads “Chrome for Testing” from Google once for it (about 200 MB) – a separate program with its own icon in the Dock. You sign in there once, the sign-ins stay. Your Chrome and your profiles stay untouched.',
        { product }
      )
    ],
    ['chrome-user', t('My Chrome'), t('{product} connects to your running Chrome and opens its own windows there. {product} does not read or close your other tabs.', { product })]
  ]
}

export function BrowserEngineSetting() {
  const s = useApi('browser.engine', [])
  const ext = useApi('browser.extensionStatus', [])
  const viaExtension = ext.data?.canControl ?? false
  const [busy, setBusy] = useState(false)
  const current = s.data?.engine ?? 'builtin'
  const chromeInstalled = s.data?.chromeInstalled ?? true
  const testChrome: TestChromeStatus = s.data?.testChrome ?? { state: 'missing' }
  const idleMinutes = s.data?.testChromeIdleMinutes ?? 10
  const isUnavailable = (id: BrowserEngine) => (id === 'chrome-user' && !chromeInstalled) || (id === 'chrome-profile' && testChrome.state === 'unsupported')
  // Poll progress: every second while downloading, otherwise every 5 s (a tool can start the download at any time)
  const reload = s.reload
  const polling = current === 'chrome-profile' && testChrome.state !== 'ready' && testChrome.state !== 'unsupported'
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(reload, testChrome.state === 'downloading' ? 1000 : 5000)
    return () => clearInterval(timer)
  }, [polling, testChrome.state, reload])
  const reloadExt = ext.reload
  useEffect(() => {
    if (current !== 'chrome-user') return
    const timer = setInterval(reloadExt, 3000)
    return () => clearInterval(timer)
  }, [current, reloadExt])
  const retryDownload = async () => {
    if ((await act('browser.installTestChrome')) !== undefined) s.reload()
  }
  const setIdle = async (v: string) => {
    if ((await act('browser.setTestChromeIdle', Number(v))) !== undefined) s.reload()
  }
  const pick = async (v: BrowserEngine) => {
    if (busy || v === current) return
    if (isUnavailable(v)) return
    setBusy(true)
    if ((await act('browser.setEngine', v)) !== undefined) s.reload()
    setBusy(false)
  }
  const windowPerThread = s.data?.chromeWindowPerThread ?? false
  const toggleWindowPerThread = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    if ((await act('browser.setChromeWindowPerThread', on)) !== undefined) s.reload()
    setBusy(false)
  }
  const overlay = s.data?.overlay ?? true
  const toggleOverlay = async (on: boolean) => {
    if (busy) return
    setBusy(true)
    if ((await act('browser.setOverlay', on)) !== undefined) s.reload()
    setBusy(false)
  }
  const openInspect = async () => {
    const ok = await act('browser.openChromeInspect')
    if (ok) return
    try {
      await navigator.clipboard.writeText(INSPECT_URL)
      toast.info(t('Chrome could not be opened. Address copied: {url}', { url: INSPECT_URL }))
    } catch {
      toast.info(t('Please open in Chrome: {url}', { url: INSPECT_URL }))
    }
  }
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-4" data-testid="browser-engine-setting">
      <span className="flex min-w-0 flex-col">
        <span className="text-[14px] font-medium">{t('Browser for tests')}</span>
        <span className="text-[13px] leading-normal text-muted">
          {t(
            'What agents use to open, read and operate websites. Website permissions and questions apply the same in every browser. Projects with “Network: deny” always use the built-in browser. Switching closes the agents’ open browser windows.'
          )}
        </span>
      </span>
      <RadioGroup label={t('Browser for tests')} className="flex flex-col gap-2">
        {options().map(([id, label, hint]) => {
          const unavailable = isUnavailable(id)
          return (
            <label key={id} className={cx('flex items-start gap-2 text-[13.5px]', busy || unavailable ? 'text-muted' : 'cursor-pointer')}>
              <Radio checked={current === id} onSelect={() => void pick(id)} label={label} className="mt-0.5" />
              <span className="flex min-w-0 flex-col">
                <span>
                  {label}
                  {unavailable && (
                    <span className="ml-1.5 text-[12px] text-muted">{id === 'chrome-user' ? t('(Google Chrome not found)') : t('(not available on this system)')}</span>
                  )}
                </span>
                <span className="text-[12.5px] leading-snug text-muted">{hint}</span>
              </span>
            </label>
          )
        })}
      </RadioGroup>
      {current === 'chrome-profile' && (
        <div className="ml-6 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug" data-testid="test-chrome-status">
          <span>
            {testChrome.state === 'ready' && (testChrome.version ? t('Test Chrome is ready (version {version}).', { version: testChrome.version }) : t('Test Chrome is ready.'))}
            {testChrome.state === 'missing' && t('Test Chrome is not downloaded yet – that happens on its own with the first browser tool.')}
            {testChrome.state === 'downloading' && (
              <>
                {testChrome.version
                  ? t('Downloading test Chrome (version {version}) … {pct} %', { version: testChrome.version, pct: Math.round((testChrome.progress ?? 0) * 100) })
                  : t('Downloading test Chrome … {pct} %', { pct: Math.round((testChrome.progress ?? 0) * 100) })}
              </>
            )}
            {testChrome.state === 'error' && (
              <>
                <span className="font-medium">{t('Download failed:')}</span> {testChrome.error}
              </>
            )}
            {testChrome.state === 'unsupported' && t('Chrome for Testing is not available for this system. Please choose “Built-in”.')}
          </span>
          {testChrome.state === 'downloading' && (
            <span className="h-1.5 w-full overflow-hidden rounded-full bg-line-soft">
              <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round((testChrome.progress ?? 0) * 100)}%` }} />
            </span>
          )}
          {(testChrome.state === 'error' || testChrome.state === 'missing') && (
            <span>
              <Button size="sm" onClick={() => void retryDownload()}>
                {testChrome.state === 'error' ? t('Download again') : t('Download now')}
              </Button>
            </span>
          )}
          <span className="flex flex-wrap items-center gap-2 text-muted">
            {t('Quit after')}
            <Select
              size="sm"
              label={t('Quit test Chrome after')}
              value={String(idleMinutes)}
              onChange={(v) => void setIdle(v)}
              options={(TEST_CHROME_IDLE_CHOICES as readonly number[]).concat(TEST_CHROME_IDLE_CHOICES.includes(idleMinutes as never) ? [] : [idleMinutes]).map((m) => ({ value: String(m), label: t('{n} min', { n: m }) }))}
            />
            {t('without a browser tool. It is always closed when {product} quits.', { product: PRODUCT_NAME })}
          </span>
        </div>
      )}
      {current === 'chrome-user' && (
        <div className="ml-6 flex flex-col gap-2 rounded-[9px] border border-line3 bg-surface px-3 py-2.5 text-[12.5px] leading-snug">
          <span>
            <span className="font-medium">{t('Important:')}</span> {t('{product} can then use all sign-ins of this Chrome profile – on every website you allow.', { product: PRODUCT_NAME })}
          </span>
          <span className="text-muted">
            {viaExtension
              ? t('The Chrome extension is connected: {product} controls its tabs through it, without Chrome asking each time. While it does, Chrome shows a bar at the top; “Cancel” there ends control.', { product: PRODUCT_NAME })
              : t('Without prompts: load the Chrome extension below. {product} then controls its tabs through it, and Chrome only shows a bar at the top while it does. Without the extension (Chrome 144 or newer): open {url} in Chrome and turn on “Remote debugging”; Chrome then asks again on every new connection.', { url: INSPECT_URL, product: PRODUCT_NAME })}
          </span>
          {!viaExtension && (
            <span>
              <Button size="sm" onClick={() => void openInspect()} disabled={!chromeInstalled}>
                {t('Open in Chrome')}
              </Button>
            </span>
          )}
        </div>
      )}
      {current !== 'builtin' && (
        <label className={cx('mt-1 flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
          <Checkbox className="mt-[3px]" checked={windowPerThread} disabled={busy} onChange={(v) => void toggleWindowPerThread(v)} />
          <span className="flex min-w-0 flex-col">
            <span>{t('Separate window per thread')}</span>
            <span className="text-[12.5px] leading-snug text-muted">
              {t('Off (default): agents open a background tab in your front Chrome window, in the tab group “{product}”, without taking focus from you. Applies to newly opened tabs.', { product: PRODUCT_NAME })}
            </span>
          </span>
        </label>
      )}
      <label className={cx('mt-1 flex items-start gap-2 text-[13.5px]', busy ? 'text-muted' : 'cursor-pointer')}>
        <Checkbox className="mt-[3px]" checked={overlay} disabled={busy} onChange={(v) => void toggleOverlay(v)} />
        <span className="flex min-w-0 flex-col">
          <span>{t('Show cursor and status')}</span>
          <span className="text-[12.5px] leading-snug text-muted">
            {t('In the controlled page a blue cursor shows where the agent clicks and types, and a bar shows what it is doing. The agent itself sees none of it. Off: no delay from the animation.')}
          </span>
        </span>
      </label>
      <ChromeExtensionSetting chromeInstalled={chromeInstalled} />
    </div>
  )
}
