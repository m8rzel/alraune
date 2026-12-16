import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { friendlyError, invoke, isMissingHandler, onPtyData } from '../lib/api'
import { Empty } from './ui'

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

/** Echtes Terminal im Arbeitsordner des Threads (pty.* + onPty). */
export function TerminalView({ threadId }: { threadId: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<{ text: string; missing: boolean } | null>(null)
  const [exited, setExited] = useState(false)

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      theme: THEME,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: false,
      scrollback: 5000
    })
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
