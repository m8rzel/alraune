// Own images as project icons: one shared list for all places that show a project, and scaling down a chosen file.
import { useSyncExternalStore } from 'react'
import { PROJECT_ICON_MAX_BYTES } from '@shared/api/project-tools'
import { t } from '@shared/i18n'
import { invoke, onUiEvent } from './api'

/** Edge length of the saved image: enough for the largest place (32 px) on any display. */
const EDGE = 256
const MAX_SOURCE_BYTES = 30 * 1024 * 1024

let icons: Record<string, string> = {}
const listeners = new Set<() => void>()
let started = false
let seq = 0

export async function reloadProjectIcons(): Promise<void> {
  const my = ++seq
  const [own, there] = await Promise.all([invoke('projects.icons').catch(() => null), invoke('peers.icons').catch(() => ({}))])
  if (!own || my !== seq) return
  const next: Record<string, string> = { ...there, ...own }
  const ids = Object.keys(next)
  if (ids.length === Object.keys(icons).length && ids.every((id) => icons[id] === next[id])) return
  icons = next
  listeners.forEach((fn) => fn())
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  if (!started) {
    started = true
    onUiEvent((e) => (e.type === 'projects.changed' || e.type === 'peers.updated') && void reloadProjectIcons())
    void reloadProjectIcons()
  }
  return () => listeners.delete(fn)
}

/** Data URL of the project's own image, undefined without one. */
export function useProjectImage(projectId: string | undefined): string | undefined {
  const get = () => (projectId ? icons[projectId] : undefined)
  return useSyncExternalStore(subscribe, get, get)
}

/**
 * Background for a transparent logo that is almost black or almost white: it would disappear in dark or light mode.
 * null = the image has enough color or no transparency.
 */
export function logoBackground(rgba: Uint8ClampedArray): string | null {
  let alpha = 0
  let light = 0
  for (let i = 0; i < rgba.length; i += 4) {
    alpha += rgba[i + 3]
    light += (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * rgba[i + 3]
  }
  const pixels = rgba.length / 4
  if (!alpha || alpha > pixels * 255 * 0.95) return null
  const mean = light / alpha
  return mean < 60 ? '#ffffff' : mean > 225 ? '#26262b' : null
}

/** Any image the browser can read (PNG, JPEG, SVG, WebP, GIF, ICO …) as a small PNG, whole and centered on a transparent square. */
export async function imageFileToIcon(file: File): Promise<string> {
  const bad = () => new Error(t('This image can’t be used as an icon.'))
  if (file.size > MAX_SOURCE_BYTES) throw new Error(t('The image is too large (at most 30 MB).'))
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode().catch(() => Promise.reject(bad()))
    // An SVG without a size reports 0: then it fills the square
    const w = img.naturalWidth || EDGE
    const h = img.naturalHeight || EDGE
    const fit = EDGE / Math.max(w, h)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = EDGE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw bad()
    ctx.imageSmoothingQuality = 'high'
    const draw = (scale: number) => ctx.drawImage(img, (EDGE - w * scale) / 2, (EDGE - h * scale) / 2, w * scale, h * scale)
    draw(fit)
    // Only the image itself, not the margins of a wide or tall one
    const iw = Math.max(1, Math.floor(w * fit))
    const ih = Math.max(1, Math.floor(h * fit))
    const background = logoBackground(ctx.getImageData(Math.floor((EDGE - iw) / 2), Math.floor((EDGE - ih) / 2), iw, ih).data)
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, EDGE, EDGE)
      draw(fit * 0.8)
    }
    const out = canvas.toDataURL('image/png')
    if (out.length * 0.75 > PROJECT_ICON_MAX_BYTES) throw bad()
    return out
  } finally {
    URL.revokeObjectURL(url)
  }
}
