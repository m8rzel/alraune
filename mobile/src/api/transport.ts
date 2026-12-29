// Shared transport interface: tailnet (direct), sync (fallback, still a stub) and demo (sample data).
import type { EventsResponse, Hello, RemoteApi, RemoteChannel } from './contract'

export type Args<C extends RemoteChannel> = Parameters<RemoteApi[C]>
export type Result<C extends RemoteChannel> = ReturnType<RemoteApi[C]>

export type TransportKind = 'tailnet' | 'sync' | 'demo'

export interface PollOptions {
  /** bootId from the last response; the Mac reports reset if it has restarted in the meantime. */
  boot?: string
  signal?: AbortSignal
}

export interface Transport {
  readonly kind: TransportKind
  call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>>
  /** Long poll: events after `after`, waits at most `wait` seconds (≤ 25). */
  poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse>
  hello(): Promise<Hello>
  /**
   * Address for the preview of an artifact in a WebView (http URL with a short-lived token) or finished HTML
   * (demo). null = no preview possible.
   */
  artifactPreview(artifactId: string): Promise<{ uri: string; runtime?: ArtifactRuntime | null } | { html: string } | null>
  /** Address of a video in the chat for the player (http URL with a short-lived token). */
  mediaUrl(path: string): Promise<string>
  /** Let the Mac build an artifact as a file (format from remote.artifact.options): address to load it from (short-lived) and its name. */
  artifactFile(artifactId: string, format: string, version: number | null): Promise<{ url: string; name: string }>
  /** Request of a live page from the preview; runs on the Mac, read only. Returns the broker's response. */
  artifactCall(token: string, req: unknown): Promise<unknown>
  /** Address of the simulator's live picture (JPEGs as multipart) for an <img> in a WebView; every call gives a new one. */
  simPicture(threadId: string): Promise<string>
}

/** Live parts of a preview: token for requests and what the page may use (read only). */
export interface ArtifactRuntime {
  token: string
  capabilities: string[]
  userId: string | null
}

/** Path to the Mac not reachable (network, timeout, no Alraune) – switching to another path is allowed here. */
export class UnreachableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnreachableError'
  }
}

/** The Mac answered, but refused or reported an error – no path switch. */
export class RemoteCallError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'RemoteCallError'
  }
}

/** Internal marker for an aborted request (compared, never shown). */
export const ABORTED = 'Aborted'

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}
