import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { friendlyError, invoke, isMissingHandler, onPtyData } from '../lib/api'
import { Empty } from './ui'
import { useIsDark } from '../lib/theme'

// Helles Thema passend zum Design
const THEME = {
  background: '#FBFAF8',
  foreground: '#1F1E1D',
  cursor: '#C96A4A',
  cursorAccent: '#FBFAF8',
  selectionBackground: 'rgba(201,106,74,0.22)',
  black: '#1F1E1D',
  red: '#B8433A',
  green: '#2E7D57',
  yellow: '#A3561E',
  blue: '#3559B8',
  magenta: '#7A5BD6',
  cyan: '#2B7A8C',
  white: '#8A8985',
  brightBlack: '#6B6A66',
  brightRed: '#C9543F',
  brightGreen: '#3A7D5C',
  brightYellow: '#B5611E',
  brightBlue: '#2F6FEB',
  brightMagenta: '#5B46C2',
  brightCyan: '#2F8FA3',
  brightWhite: '#4A4945'
}
const THEME_DARK = {
  background: '#262624',
  foreground: '#ECEBE7',
  cursor: '#C96A4A',
  cursorAccent: '#262624',
  selectionBackground: 'rgba(201,106,74,0.35)',
  black: '#2A2A28',
  red: '#E5867A',
  green: '#7CC39A',
  yellow: '#E0B65C',
  blue: '#8AA8F0',
  magenta: '#B5A8F2',
  cyan: '#7CC6D6',
  white: '#C4C2BA',
  brightBlack: '#85847E',
  brightRed: '#F0A296',
  brightGreen: '#9AD6B2',
  brightYellow: '#EBC97E',
  brightBlue: '#A8BFF5',
  brightMagenta: '#CABFF7',
  brightCyan: '#9AD6E3',
  brightWhite: '#ECEBE7'
}

/** Echtes Terminal im Arbeitsordner des Threads (pty.* + onPty). */
export function TerminalView({ threadId }: { threadId: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<{ text: string; missing: boolean } | null>(null)
  const [exited, setExited] = useState(false)
  const termRef = useRef<Terminal | null>(null)
  const dark = useIsDark()
  // Theme-Wechsel bei offenem Terminal sofort übernehmen
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = dark ? THEME_DARK : THEME
  }, [dark])

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      theme: document.documentElement.classList.contains('dark') ? THEME_DARK : THEME,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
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
        /* Container noch ohne Größe */
      }
    }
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
        <Empty title={error.missing ? 'Terminal ist noch nicht verfügbar' : 'Terminal konnte nicht starten'}>{error.missing ? 'Sobald der Thread-Dienst läuft, öffnet sich hier eine Shell im Arbeitsordner des Threads.' : error.text}</Empty>
      </div>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={host} className="min-h-0 flex-1 bg-[#FBFAF8]" />
      {exited && <div className="border-t border-[#F0EEEA] px-3.5 py-1.5 text-xs text-muted">Die Shell wurde beendet.</div>}
    </div>
  )
}
