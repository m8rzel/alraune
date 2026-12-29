// Direct path in the tailnet: http to Alraune's peer server on the Mac (WireGuard encrypts the path).
// Without an Origin header, with x-leitstand: 1 – that is how the Mac recognizes the app; it checks who may access via tailscale whois.
import { DEFAULT_PEER_PORT, type EventsResponse, type Hello, type RemoteChannel } from './contract'
import { ABORTED, RemoteCallError, UnreachableError, type Args, type ArtifactRuntime, type PollOptions, type Result, type Transport } from './transport'
import { t } from '@/i18n'

const CALL_TIMEOUT_MS = 15_000
/** Rendering a long page or many boards as PDF or images takes its time */
const FILE_TIMEOUT_MS = 180_000
/** Uploading a page with its images to the sync server, or starting several interrupted threads one after the other */
const LINK_TIMEOUT_MS = 90_000
const HELLO_TIMEOUT_MS = 6_000

/** Turn an address like "100.84.12.7", "mac-mini.tail1234.ts.net" or "mac-mini:47821" into a base URL. */
export function baseUrlFor(address: string): string {
  let a = address.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(a)) a = `http://${a}`
  const hostPort = a.replace(/^https?:\/\//i, '').split('/')[0]
  return /:\d+$/.test(hostPort) ? a : `${a}:${DEFAULT_PEER_PORT}`
}

/** Translate the Mac's error message per HTTP status into a sentence for the app. */
function statusMessage(status: number, serverError: string | null): string {
  if (status === 403)
    return serverError
      ? t('The Mac refuses: {error}. Try again in a moment – a newly connected iPhone is not recognized for up to 60 s. Otherwise check that the iPhone and the Mac use the same Tailscale account.', { error: serverError })
      : t('The Mac refuses. Try again in a moment – a newly connected iPhone is not recognized for up to 60 s. Otherwise check that the iPhone and the Mac use the same Tailscale account.')
  if (status === 503) return serverError ?? t('The Mac is not ready yet. Try again in a moment.')
  return serverError ?? t('The Mac reports error {status}.', { status })
}

export class TailnetTransport implements Transport {
  readonly kind = 'tailnet' as const
  readonly baseUrl: string

  constructor(address: string) {
    this.baseUrl = baseUrlFor(address)
  }

  private async request(path: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<unknown> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const onOuter = () => ctrl.abort()
    outer?.addEventListener('abort', onOuter)
    let res: Response
    try {
      // Deliberately no Origin header: React Native does not set one, and the Mac rejects requests with an Origin.
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { 'x-leitstand': '1', accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
        signal: ctrl.signal,
      })
    } catch {
      if (outer?.aborted) throw new UnreachableError(ABORTED)
      if (ctrl.signal.aborted) throw new UnreachableError(t('Timed out – the Mac is not responding. Is it awake with Alraune open?'))
      throw new UnreachableError(t('Mac unreachable. Is Tailscale running on the iPhone (same account) and Alraune on the Mac?'))
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener('abort', onOuter)
    }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    const serverError = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : null
    if (res.status !== 200) {
      if (res.status === 404 && !serverError) throw new UnreachableError(t('No Alraune with remote control is running at this address.'))
      throw new RemoteCallError(statusMessage(res.status, serverError), res.status)
    }
    if (serverError) throw new RemoteCallError(serverError, 400)
    return body
  }

  async hello(): Promise<Hello> {
    const body = (await this.request('/leitstand/hello', { method: 'GET' }, HELLO_TIMEOUT_MS)) as Hello | null
    if (!body || body.app !== 'leitstand') throw new UnreachableError(t('No Alraune responds at this address.'))
    return body
  }

  async call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    const body = (await this.request('/leitstand/remote/call', { method: 'POST', body: JSON.stringify({ channel, args }) }, channel === 'remote.artifact.link' || channel === 'threads.resumeInterrupted' ? LINK_TIMEOUT_MS : CALL_TIMEOUT_MS)) as {
      result?: unknown
    } | null
    return (body?.result ?? null) as Result<C>
  }

  async artifactPreview(artifactId: string): Promise<{ uri: string; runtime: ArtifactRuntime | null } | null> {
    const body = (await this.request('/leitstand/remote/artifact-token', { method: 'POST', body: JSON.stringify({ artifactId }) }, CALL_TIMEOUT_MS)) as {
      result?: { path?: string; token?: string; runtime?: { capabilities?: unknown; userId?: unknown } | null }
    } | null
    const path = body?.result?.path
    if (!path) return null
    const rt = body?.result?.runtime
    const runtime =
      rt && typeof body?.result?.token === 'string' && Array.isArray(rt.capabilities)
        ? { token: body.result.token, capabilities: rt.capabilities.filter((x): x is string => typeof x === 'string'), userId: typeof rt.userId === 'string' ? rt.userId : null }
        : null
    return { uri: `${this.baseUrl}${path}`, runtime }
  }

  async artifactCall(token: string, req: unknown): Promise<unknown> {
    const body = (await this.request('/leitstand/remote/artifact-call', { method: 'POST', body: JSON.stringify({ token, req }) }, CALL_TIMEOUT_MS)) as { result?: unknown } | null
    return body?.result ?? null
  }

  async mediaUrl(path: string): Promise<string> {
    const body = (await this.request('/leitstand/remote/media-token', { method: 'POST', body: JSON.stringify({ path }) }, CALL_TIMEOUT_MS)) as { result?: { path?: string } } | null
    if (!body?.result?.path) throw new RemoteCallError(t('The preview could not be loaded.'), 400)
    return `${this.baseUrl}${body.result.path}`
  }

  async artifactFile(artifactId: string, format: string, version: number | null): Promise<{ url: string; name: string }> {
    const body = (await this.request('/leitstand/remote/artifact-download', { method: 'POST', body: JSON.stringify({ artifactId, format, version }) }, FILE_TIMEOUT_MS)) as { result?: { path?: string; name?: string } } | null
    const { path, name } = body?.result ?? {}
    if (!path || !name) throw new RemoteCallError(t('The file could not be loaded from the Mac.'), 400)
    return { url: `${this.baseUrl}${path}`, name }
  }

  async simPicture(threadId: string): Promise<string> {
    const { path } = await this.call('remote.sim.ticket', threadId)
    return `${this.baseUrl}${path}`
  }

  async poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse> {
    const w = Math.max(0, Math.min(25, Math.round(wait)))
    const boot = opts?.boot ? `&boot=${encodeURIComponent(opts.boot)}` : ''
    const body = (await this.request(`/leitstand/remote/events?after=${after}${boot}&wait=${w}`, { method: 'GET' }, (w + 10) * 1000, opts?.signal)) as
      | EventsResponse
      | null
    return { bootId: body?.bootId ?? '', seq: body?.seq ?? after, events: body?.events ?? [], reset: !!body?.reset }
  }
}
