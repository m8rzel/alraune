// Live notifications: keeps open WebSockets per account and reports new feed states as well as changes to sharing.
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

  /** Notification to all connections of the accounts: sharing (members, key rotations, organizations) and { type:'billing' } */
  push(accountIds: Iterable<string>, message: LiveShareMessage): void {
    const msg = JSON.stringify(message)
    for (const id of new Set(accountIds)) for (const c of this.byAccount.get(id) ?? []) if (c.socket.readyState === 1) c.socket.send(msg)
  }

  /** close connections of a revoked device */
  closeDevice(deviceId: string): void {
    for (const set of this.byAccount.values()) for (const c of set) if (c.deviceId === deviceId) c.socket.close(4401, 'Device revoked')
  }

  /** close connections of ended sessions (sign-out, revocation of the issuing device) */
  closeSessions(tokenHashes: Iterable<string>, reason = 'Session ended'): void {
    const set = new Set(tokenHashes)
    if (set.size === 0) return
    for (const conns of this.byAccount.values()) for (const c of conns) if (set.has(c.tokenHash)) c.socket.close(4401, reason)
  }

  /** close all connections of an account (account scheduled for deletion) */
  closeAccount(accountId: string, code: number, reason: string): void {
    for (const c of this.byAccount.get(accountId) ?? []) c.socket.close(code, reason)
  }

  closeAll(): void {
    for (const set of this.byAccount.values()) for (const c of set) c.socket.close(1001, 'Server shutting down')
  }

  get size(): number {
    let n = 0
    for (const s of this.byAccount.values()) n += s.size
    return n
  }
}
