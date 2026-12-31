// Artifacts of another computer for the same read-only views as here: built from the files its preview delivers anyway.
// Nothing new is asked of the other computer, so this also works with an older version over there.
import type { ArtifactVersionPreview, DesignView } from '@shared/api/hub'
import { t } from '@shared/i18n'
import { parseManifest } from '../hub/design'

const MAX_BYTES = 64 * 1024 * 1024
const MAX_CSV = 4 * 1024 * 1024

/** File of the artifact over there, rel as in the artifact scheme (@v<n>/…) */
export type PeerRead = (rel: string) => Promise<Response>

/** Calls answered here from the files over there */
export const PEER_VIEWS: ReadonlySet<string> = new Set(['hub.design.get', 'hub.design.boardHtml', 'hub.artifacts.pdfData', 'hub.artifacts.versionPreview'])

const at = (version: unknown, rel = ''): string => (Number.isSafeInteger(version) && (version as number) > 0 ? `@v${version as number}/` : '') + rel

async function bytes(res: Response): Promise<Buffer> {
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`)
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error(t('File is too large'))
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new Error(t('File is too large'))
  return buf
}

async function design(id: string, version: unknown, read: PeerRead): Promise<DesignView | null> {
  const res = await read(at(version, 'design.json'))
  if (res.status === 404) return null // plain page
  const manifest = parseManifest((await bytes(res)).toString('utf8'))
  return { artifactId: id, title: manifest.title, version: Number(version) || 1, current: false, manifest }
}

async function preview(version: unknown, read: PeerRead): Promise<ArtifactVersionPreview> {
  const res = await read(at(version))
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim()
  const body = await bytes(res)
  if (type.startsWith('image/')) return { kind: 'image', dataUrl: `data:${type};base64,${body.toString('base64')}` }
  if (type === 'text/csv' || type === 'text/tab-separated-values') {
    if (body.length <= MAX_CSV) return { kind: 'file', csv: body.toString('utf8'), csvTruncated: false }
    const head = body.subarray(0, MAX_CSV).toString('utf8')
    return { kind: 'file', csv: head.slice(0, head.lastIndexOf('\n') + 1 || undefined), csvTruncated: true }
  }
  return { kind: 'file' }
}

export async function peerView(channel: string, args: unknown[], read: PeerRead): Promise<unknown> {
  const id = String(args[0])
  if (channel === 'hub.design.get') return design(id, args[1], read)
  if (channel === 'hub.design.boardHtml') {
    if (typeof args[1] !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(args[1])) throw new Error(t('Board not found'))
    return (await bytes(await read(at(args[2], `boards/${args[1]}.html`)))).toString('utf8')
  }
  if (channel === 'hub.artifacts.pdfData') {
    const res = await read(at(args[1]))
    const body = await bytes(res)
    if (!(res.headers.get('content-type') ?? '').startsWith('application/pdf')) throw new Error(t('Not a PDF'))
    return new Uint8Array(body)
  }
  return preview(args[1], read)
}
