// Changing the sizes of a model with its sliders: builds it with other numbers for the preview, or writes them into the source
// and saves a new version. The numbers come from the page, which is untrusted: only declared sizes count, within their limits.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { t } from '@shared/i18n'
import type { LoadArea, LoadCase, LoadResult } from '@shared/model-load'
import { areaMover } from '@shared/model-move'
import { limitSize, readModelData, unpackGeometry, writeSizes, type ModelInfo, type ModelSizePreview } from '@shared/model3d'
import { getCtx, getRepo } from '../context'
import { artifactRestriction, assertArtifactWritable } from '../sync/artifact-guard'
import { buildModelPage, computeLoads, pageWith, runBuild, type BuiltModel } from './builder'
import { isModelArtifact, modelInfoOf } from './models'

/** The cases as the agent wrote them, without their results */
export const plainCases = (l: (LoadCase & { result: LoadResult })[] = []): LoadCase[] => l.map(({ result: _, ...c }) => c)

/**
 * Builds a new source with the scenes and load tests of the old model. The shape has changed, so the tests are computed again.
 * before: the old page; with it the areas of the tests go along with the part, because nobody is there to place them anew (sliders)
 */
export async function rebuild(old: ModelInfo, source: string, before = ''): Promise<BuiltModel & { errors: string[] }> {
  const m = await buildModelPage(old.title, source, old.scenes, old.loads ? old.loads.length * 180_000 : 0)
  if (!old.loads) return { ...m, errors: [] }
  const plain = plainCases(old.loads)
  const compute = async (cases: LoadCase[]): Promise<BuiltModel & { errors: string[] }> => {
    const { errors, ...loads } = await computeLoads(m.html, cases)
    return { ...(await pageWith(m.html, { loads })), logs: m.logs, errors }
  }
  if (!before) return compute(plain)
  const [was, now] = [before, m.html].map((html) => unpackGeometry(gunzipSync(Buffer.from(readModelData(html) ?? '', 'base64'), { maxOutputLength: 200 * 1024 * 1024 })))
  return compute(
    plain.map((c) => {
      const at = (i: ModelInfo): number => (c.part === undefined ? 0 : i.parts.findIndex((p) => p.name === c.part))
      const [a, b] = [was.parts[at(old)], now.parts[at(m.info)]]
      if (!a || !b) return c
      const move = areaMover({ part: a, circles: was.circles }, { part: b, circles: now.circles })
      const moved = <T extends { area: LoadArea }>(x: T): T => ({ ...x, area: move(x.area) })
      return { ...c, fixed: c.fixed.map(moved), loads: c.loads.map(moved) }
    })
  )
}

function savedModel(id: string): { projectId: string; version: number; info: ModelInfo; file: string } {
  const a = getRepo().getArtifact(id)
  if (!a || !isModelArtifact(a.kind, a.path)) throw new Error(t('This is not a 3D model'))
  const file = join(getCtx().dataDir, 'artifacts', a.path)
  return { projectId: a.projectId, version: a.version, info: modelInfoOf(file), file }
}

export function resizable(id: string): boolean {
  const { projectId, info } = savedModel(id)
  return !!info.sizes?.length && !artifactRestriction(projectId, `design:${id}`)
}

/** Only declared sizes, only numbers, only within the limits */
function wanted(info: ModelInfo, sizes: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of info.sizes ?? []) {
    const v = Object.hasOwn(sizes, s.label) ? sizes[s.label] : undefined
    if (typeof v === 'number' && Number.isFinite(v)) out[s.label] = limitSize(s, v)
  }
  return out
}

export async function previewSizes(id: string, sizes: Record<string, number>): Promise<ModelSizePreview> {
  const { info } = savedModel(id)
  const r = await runBuild({ source: info.source, title: info.title, want: 'view', maxBytes: 1_300_000, sizes: wanted(info, sizes) })
  return { info: { format: 1, unit: 'mm', title: info.title, size: r.size, min: r.min, volume: r.volume, area: r.area, parts: r.parts, warnings: r.warnings, sizes: r.sizes }, data: r.data }
}

/** Saves the sizes as a new version; returns what was lost with the change (load tests that no longer fit) */
export async function saveSizes(id: string, sizes: Record<string, number>, author: string): Promise<{ version: number; dropped: number }> {
  const { projectId, version, info, file } = savedModel(id)
  assertArtifactWritable(projectId, `design:${id}`)
  const values = wanted(info, sizes)
  const changed = (info.sizes ?? []).filter((s) => values[s.label] !== undefined && values[s.label] !== s.value)
  if (!changed.length) return { version, dropped: 0 }
  const m = await rebuild(info, writeSizes(info.source, values), readFileSync(file, 'utf8'))
  if (getRepo().getArtifact(id)?.version !== version) throw new Error(t('The model was changed in the meantime. Open it again.'))
  const { addVersionFromText } = await import('../hub/library')
  const a = addVersionFromText(id, { html: m.html }, changed.map((s) => `${s.label}: ${s.value} → ${values[s.label]} ${s.unit}`).join(', ').slice(0, 300), author)
  return { version: a.version, dropped: m.errors.length }
}
