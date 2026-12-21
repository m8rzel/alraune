// Schlanke Anbindung an das Chrome DevTools Protocol (CDP), ohne Electron und ohne zusätzliche Abhängigkeit.
// Zwei Wege: über die Pipe eines selbst gestarteten Chrome (--remote-debugging-pipe, Nachrichten mit \0 getrennt)
// oder per WebSocket zu einem laufenden Chrome (DevToolsActivePort). Sitzungen je Tab im „flatten“-Modus (sessionId).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

export interface CdpTransport {
  send(message: string): void
  close(): void
  onMessage: ((message: string) => void) | null
  onClose: ((reason: string) => void) | null
}

type Listener = (params: any, sessionId: string | undefined) => void

interface Pending {
  resolve(v: any): void
  reject(e: Error): void
  method: string
}

export class CdpError extends Error {
  constructor(
    message: string,
    readonly method: string
  ) {
    super(message)
  }
}

/** Eine CDP-Verbindung (Browser-Ebene). Sitzungen einzelner Tabs über das sessionId-Argument. */
export class CdpConnection {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private listeners = new Map<string, Set<Listener>>()
  private closedReason: string | null = null
  onClose: ((reason: string) => void) | null = null

  constructor(private transport: CdpTransport) {
    transport.onMessage = (m) => this.dispatch(m)
    transport.onClose = (reason) => this.handleClose(reason)
  }

  get closed(): boolean {
    return this.closedReason !== null
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    if (this.closedReason !== null) return Promise.reject(new CdpError(`Verbindung zu Chrome getrennt (${this.closedReason})`, method))
    const id = this.nextId++
    const msg: Record<string, unknown> = { id, method, params }
    if (sessionId) msg.sessionId = sessionId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        reject(new CdpError(`${method}: Chrome antwortet nicht (Zeitüberschreitung nach ${Math.round(timeoutMs / 1000)} s)`, method))
      }, timeoutMs)
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        }
      })
      try {
        this.transport.send(JSON.stringify(msg))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new CdpError(err instanceof Error ? err.message : String(err), method))
      }
    })
  }

  on(event: string, fn: Listener): () => void {
    let set = this.listeners.get(event)
    if (!set) this.listeners.set(event, (set = new Set()))
    set.add(fn)
    return () => set!.delete(fn)
  }

  close(): void {
    if (this.closedReason !== null) return
    try {
      this.transport.close()
    } catch {
      /* schon zu */
    }
    this.handleClose('geschlossen')
  }

  private dispatch(raw: string): void {
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new CdpError(`${p.method}: ${msg.error.message ?? 'Fehler'}`, p.method))
      else p.resolve(msg.result ?? {})
      return
    }
    if (typeof msg.method === 'string') {
      const set = this.listeners.get(msg.method)
      if (!set) return
      for (const fn of [...set]) {
        try {
          fn(msg.params ?? {}, msg.sessionId)
        } catch {
          /* ein kaputter Zuhörer darf die Verbindung nicht stören */
        }
      }
    }
  }

  private handleClose(reason: string): void {
    if (this.closedReason !== null) return
    this.closedReason = reason
    for (const p of this.pending.values()) p.reject(new CdpError(`Verbindung zu Chrome getrennt (${reason})`, p.method))
    this.pending.clear()
    this.onClose?.(reason)
  }
}

/** Transport über die Pipe von --remote-debugging-pipe: wir schreiben auf fd 3 von Chrome, lesen von fd 4. */
export function pipeTransport(toChrome: Writable, fromChrome: Readable): CdpTransport {
  let buf = ''
  let open = true
  const t: CdpTransport = {
    onMessage: null,
    onClose: null,
    send(message) {
      if (!open) throw new Error('Pipe zu Chrome geschlossen')
      toChrome.write(message + '\0')
    },
    close() {
      if (!open) return
      open = false
      toChrome.end()
    }
  }
  fromChrome.setEncoding('utf8')
  fromChrome.on('data', (chunk: string) => {
    buf += chunk
    let i: number
    while ((i = buf.indexOf('\0')) >= 0) {
      const m = buf.slice(0, i)
      buf = buf.slice(i + 1)
      t.onMessage?.(m)
    }
  })
  const end = (why: string) => {
    open = false
    t.onClose?.(why)
  }
  fromChrome.on('end', () => end('Chrome beendet'))
  fromChrome.on('error', (e) => end(e.message))
  toChrome.on('error', (e) => end(e.message))
  return t
}

/** Transport per WebSocket (globales WebSocket von Node/Electron). Löst erst auf, wenn die Verbindung steht. */
export function websocketTransport(url: string, timeoutMs: number): Promise<CdpTransport> {
  return new Promise((resolve, reject) => {
    let settled = false
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        ws.close()
      } catch {
        /* egal */
      }
      reject(new Error('timeout'))
    }, timeoutMs)
    const t: CdpTransport = {
      onMessage: null,
      onClose: null,
      send: (m) => ws.send(m),
      close: () => ws.close()
    }
    ws.addEventListener('open', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(t)
    })
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') t.onMessage?.(ev.data)
      else if (ev.data instanceof ArrayBuffer) t.onMessage?.(Buffer.from(ev.data).toString('utf8'))
    })
    ws.addEventListener('error', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error('refused'))
      }
    })
    ws.addEventListener('close', (ev) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`closed ${ev.code}`))
        return
      }
      t.onClose?.(`WebSocket zu (${ev.code})`)
    })
  })
}

export interface DevToolsActivePort {
  port: number
  /** Pfad der Browser-Verbindung, z. B. /devtools/browser/<id>. */
  path: string
}

/** Liest den Inhalt einer DevToolsActivePort-Datei: Zeile 1 Port, Zeile 2 Pfad. null bei ungültigem Inhalt. */
export function parseDevToolsActivePort(text: string): DevToolsActivePort | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  const port = Number(lines[0])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  const path = lines[1] ?? ''
  if (!/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(path)) return null
  return { port, path }
}

/** DevToolsActivePort im Profilordner lesen. null = Datei fehlt oder ungültig. */
export function readDevToolsActivePort(profileDir: string): DevToolsActivePort | null {
  try {
    return parseDevToolsActivePort(readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8'))
  } catch {
    return null
  }
}
