// Gemeinsame Transport-Schnittstelle: Tailnet (direkt), Sync (Rückfall, noch Stub) und Demo (Beispieldaten).
import type { EventsResponse, Hello, RemoteApi, RemoteChannel } from './contract'

export type Args<C extends RemoteChannel> = Parameters<RemoteApi[C]>
export type Result<C extends RemoteChannel> = ReturnType<RemoteApi[C]>

export type TransportKind = 'tailnet' | 'sync' | 'demo'

export interface PollOptions {
  /** bootId aus der letzten Antwort; der Mac meldet reset, wenn er inzwischen neu gestartet ist. */
  boot?: string
  signal?: AbortSignal
}

export interface Transport {
  readonly kind: TransportKind
  call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>>
  /** Long-Poll: Events nach `after`, wartet höchstens `wait` Sekunden (≤ 25). */
  poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse>
  hello(): Promise<Hello>
  /**
   * Adresse für die Vorschau eines Artefakts in einer WebView (http-URL mit kurzlebigem Token) oder fertiges HTML
   * (Demo). null = keine Vorschau möglich.
   */
  artifactPreview(artifactId: string): Promise<{ uri: string } | { html: string } | null>
}

/** Weg zum Mac nicht erreichbar (Netz, Zeitüberschreitung, kein Alraune) – hier darf auf einen anderen Weg gewechselt werden. */
export class UnreachableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnreachableError'
  }
}

/** Der Mac hat geantwortet, aber abgelehnt oder einen Fehler gemeldet – kein Wegwechsel. */
export class RemoteCallError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'RemoteCallError'
  }
}

export const ABORTED = 'Abgebrochen'

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
