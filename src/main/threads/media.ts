// Videos and audio of the chat for the player: which files it may play and the requested part of them. The phone also
// fetches images this way, to save or share the original.
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { extOf, isMedia, isPlayable, kindOf } from '@shared/result-files'
import { isRemoteUrl, remoteCachedPath } from './remote-result-files'
import { realTarget } from './result-files'

/** .mov goes out as mp4: Chromium refuses video/quicktime by name, but plays the content */
const MEDIA_MIME: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg' }
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff' }

/** The real file behind a path from the chat, null if the chat has no access or it cannot be played */
export function mediaPath(path: string): string | null {
  const here = isRemoteUrl(path) ? remoteCachedPath(path) : path
  const real = here ? realTarget(here) : null
  return real && isPlayable(real) ? real : null
}

/** For the phone: what it may play, plus attached images and videos in any format */
export function phoneMediaPath(path: string): string | null {
  const here = isRemoteUrl(path) ? remoteCachedPath(path) : path
  const real = here ? realTarget(here) : null
  return real && (isPlayable(real) || isMedia({ kind: kindOf(real) })) ? real : null
}

/** Range header for a file of this size; null = whole file, 'invalid' = not satisfiable */
export function parseRange(header: string | null | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '')
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start > end || start >= size ? 'invalid' : { start, end }
}

export interface MediaPart {
  status: number
  headers: Record<string, string>
  stream: Readable | null
}

/** The requested part as a stream: even a long video never ends up entirely in memory */
export async function openMedia(file: string, range: string | null | undefined): Promise<MediaPart | null> {
  const st = await stat(file).catch(() => null)
  if (!st?.isFile()) return null
  const headers: Record<string, string> = {
    'content-type': MEDIA_MIME[extOf(file)] ?? IMAGE_MIME[extOf(file)] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'",
    'cache-control': 'no-store'
  }
  const r = parseRange(range, st.size)
  if (r === 'invalid') return { status: 416, headers: { ...headers, 'content-range': `bytes */${st.size}`, 'content-length': '0' }, stream: null }
  if (!r) return { status: 200, headers: { ...headers, 'content-length': String(st.size) }, stream: createReadStream(file) }
  return {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${r.start}-${r.end}/${st.size}`, 'content-length': String(r.end - r.start + 1) },
    stream: createReadStream(file, { start: r.start, end: r.end })
  }
}
