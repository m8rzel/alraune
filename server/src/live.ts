// Live-Meldungen: hält offene WebSockets je Konto und meldet neue Feed-Stände sowie Änderungen am Teilen.
import type { LiveMessage, LiveShareMessage } from '@alraune/protocol'

export interface LiveSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
  readonly readyState: number
}

interface Conn {
  socket: LiveSocket
  accountId: string
  deviceId: string | null
  tokenHash: string
}

export class LiveHub {
  private readonly byAccount = new Map<string, Set<Conn>>()

  add(socket: LiveSocket, accountId: string, deviceId: string | null, tokenHash: string): () => void {
    const c: Conn = { socket, accountId, deviceId, tokenHash }
    let set = this.byAccount.get(accountId)
    if (!set) this.byAccount.set(accountId, (set = new Set()))
    set.add(c)
    return () => {
      set.delete(c)
      if (set.size === 0) this.byAccount.delete(accountId)
    }
  }

  notify(accountIds: string[], last: number): void {
    const msg = JSON.stringify({ type: 'feed', last } satisfies LiveMessage)
    for (const id of accountIds) for (const c of this.byAccount.get(id) ?? []) if (c.socket.readyState === 1) c.socket.send(msg)
  }

  /** Meldung an alle Verbindungen der Konten: Teilen (Mitglieder, Schlüsselwechsel, Organisationen) und { type:'billing' } */
  push(accountIds: Iterable<string>, message: LiveShareMessage): void {
    const msg = JSON.stringify(message)
    for (const id of new Set(accountIds)) for (const c of this.byAccount.get(id) ?? []) if (c.socket.readyState === 1) c.socket.send(msg)
  }

  /** Verbindungen eines widerrufenen Geräts schließen */
  closeDevice(deviceId: string): void {
    for (const set of this.byAccount.values()) for (const c of set) if (c.deviceId === deviceId) c.socket.close(4401, 'Gerät widerrufen')
  }

  /** Verbindungen beendeter Sitzungen schließen (Abmelden, Widerruf des ausstellenden Geräts) */
  closeSessions(tokenHashes: Iterable<string>, reason = 'Sitzung beendet'): void {
    const set = new Set(tokenHashes)
    if (set.size === 0) return
    for (const conns of this.byAccount.values()) for (const c of conns) if (set.has(c.tokenHash)) c.socket.close(4401, reason)
  }

  /** alle Verbindungen eines Kontos schließen (Konto zum Löschen vorgemerkt) */
  closeAccount(accountId: string, code: number, reason: string): void {
    for (const c of this.byAccount.get(accountId) ?? []) c.socket.close(code, reason)
  }

  closeAll(): void {
    for (const set of this.byAccount.values()) for (const c of set) c.socket.close(1001, 'Server fährt herunter')
  }

  get size(): number {
    let n = 0
    for (const s of this.byAccount.values()) n += s.size
    return n
  }
}
