import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { friendlyError, invoke, isMissingHandler, onPtyData } from '../lib/api'
import { Empty } from './ui'
import { useIsDark } from '../lib/theme'

// Light theme matching the design
const THEME = {
  background: '#F5F5F6',
  foreground: '#111113',
  cursor: '#3E63FF',
  cursorAccent: '#F5F5F6',
  selectionBackground: 'rgba(62,99,255,0.2)',
  black: '#111113',
  red: '#B8433A',
  green: '#2E7D57',
  yellow: '#A3561E',
  blue: '#3559B8',
  magenta: '#7A5BD6',
  cyan: '#2B7A8C',
  white: '#8B8B93',
  brightBlack: '#5F5F67',
  brightRed: '#C9543F',
  brightGreen: '#3A7D5C',
  brightYellow: '#B5611E',
  brightBlue: '#2F6FEB',
  brightMagenta: '#5B46C2',
  brightCyan: '#2F8FA3',
  brightWhite: '#3F3F46'
}
const THEME_DARK = {
  background: '#232327',
  foreground: '#EDEDEF',
  cursor: '#7B93FF',
  cursorAccent: '#232327',
  selectionBackground: 'rgba(123,147,255,0.3)',
  black: '#1F1F23',
  red: '#E5867A',
  green: '#7CC39A',
  yellow: '#E0B65C',
  blue: '#8AA8F0',
  magenta: '#B5A8F2',
  cyan: '#7CC6D6',
  white: '#BDBDC4',
  brightBlack: '#6E6E76',
  brightRed: '#F0A296',
  brightGreen: '#9AD6B2',
  brightYellow: '#EBC97E',
  brightBlue: '#A8BFF5',
  brightMagenta: '#CABFF7',
  brightCyan: '#9AD6E3',
  brightWhite: '#EDEDEF'
}

/** Real terminal in the thread's working folder (pty.* + onPty). */
export function TerminalView({ threadId }: { threadId: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<{ text: string; missing: boolean } | null>(null)
  const [exited, setExited] = useState(false)
  const termRef = useRef<Terminal | null>(null)
  const dark = useIsDark()
  // Apply a theme change immediately while the terminal is open
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = dark ? THEME_DARK : THEME
  }, [dark])

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      theme: document.documentElement.classList.contains('dark') ? THEME_DARK : THEME,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current)
    let ptyId: string | null = null
    let disposed = false
    const safeFit = () => {
      try {
        fit.fit()
        if (ptyId) void invoke('pty.resize', ptyId, term.cols, term.rows).catch(() => {})
      } catch {
        /* Container has no size yet */
      }
    }
    // JetBrains Mono only loads on demand: measure the cell width again afterwards, otherwise the fallback font's spacing remains
    void document.fonts.load('13px "JetBrains Mono Variable"').then(() => {
      if (disposed) return
      const family = term.options.fontFamily
      term.options.fontFamily = 'monospace' // xterm only re-measures when the value changes
      term.options.fontFamily = family
      safeFit()
    }).catch(() => {})
    safeFit()
    const offData = onPtyData((e) => {
      if (e.ptyId !== ptyId) return
      if (e.data) term.write(e.data)
      if (e.exited) setExited(true)
    })
    const sub = term.onData((d) => {
      if (ptyId) void invoke('pty.write', ptyId, d).catch(() => {})
    })
    invoke('pty.open', threadId)
      .then((res) => {
        if (disposed) {
          void invoke('pty.close', res.ptyId).catch(() => {})
          return
        }
        ptyId = res.ptyId
        if (res.backlog) term.write(res.backlog)
        safeFit()
        term.focus()
      })
      .catch((err) => setError({ text: friendlyError(err), missing: isMissingHandler(err) }))
    const ro = new ResizeObserver(() => safeFit())
    ro.observe(host.current)
    return () => {
      disposed = true
      ro.disconnect()
      offData()
      sub.dispose()
      if (ptyId) void invoke('pty.close', ptyId).catch(() => {})
      termRef.current = null
      term.dispose()
    }
  }, [threadId])

  if (error)
    return (
      <div className="p-4">
        <Empty title={error.missing ? t('Terminal isn’t available yet') : t('Terminal couldn’t start')}>{error.missing ? t('As soon as the thread service is running, a shell opens here in the thread’s working folder.') : error.text}</Empty>
      </div>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={host} className="min-h-0 flex-1 bg-[#FBFAF8]" />
      {exited && <div className="border-t border-[#F0EEEA] px-3.5 py-1.5 text-xs text-muted">{t('The shell has exited.')}</div>}
    </div>
  )
}
