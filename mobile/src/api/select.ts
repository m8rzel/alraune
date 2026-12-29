// Choosing the path to a Mac: tailnet first, fall back to sync if the tailnet is not reachable.
// If the Mac answers with an error (RemoteCallError), there is no switch – the error stands.
import type { EventsResponse, Hello, RemoteChannel } from './contract'
import { SyncTransport } from './sync'
import { TailnetTransport } from './tailnet'
import { ABORTED, UnreachableError, type Args, type PollOptions, type Result, type Transport, type TransportKind } from './transport'

export class FallbackTransport implements Transport {
  /** Path the last successful call went through. */
  kind: TransportKind

  constructor(
    private readonly primary: Transport,
    private readonly fallback: Transport
  ) {
    this.kind = primary.kind
  }

  private async run<T>(fn: (t: Transport) => Promise<T>): Promise<T> {
    try {
      const r = await fn(this.primary)
      this.kind = this.primary.kind
      return r
    } catch (err) {
      if (!(err instanceof UnreachableError) || err.message === ABORTED) throw err
      try {
        const r = await fn(this.fallback)
        this.kind = this.fallback.kind
        return r
      } catch {
        // The fallback did not work either: the message of the direct path is the more helpful one
        throw err
      }
    }
  }

  call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    return this.run((t) => t.call(channel, ...args))
  }

  poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse> {
    return this.run((t) => t.poll(after, wait, opts))
  }

  hello(): Promise<Hello> {
    return this.run((t) => t.hello())
  }

  artifactPreview(artifactId: string): ReturnType<Transport['artifactPreview']> {
    return this.run((t) => t.artifactPreview(artifactId))
  }

  artifactCall(token: string, req: unknown): Promise<unknown> {
    return this.run((t) => t.artifactCall(token, req))
  }

  mediaUrl(path: string): Promise<string> {
    return this.run((t) => t.mediaUrl(path))
  }

  artifactFile(artifactId: string, format: string, version: number | null): Promise<{ url: string; name: string }> {
    return this.run((t) => t.artifactFile(artifactId, format, version))
  }

  simPicture(threadId: string): Promise<string> {
    return this.run((t) => t.simPicture(threadId))
  }
}

export function transportForAddress(address: string): Transport {
  return new FallbackTransport(new TailnetTransport(address), new SyncTransport())
}
