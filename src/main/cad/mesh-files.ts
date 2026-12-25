// STL and 3MF from the finished mesh. Both are simple formats; 3MF keeps the parts apart, with name and color.
import type { MeshPart, ModelPartInfo, Vec3 } from '@shared/model3d'
import { buildZip } from '../hub/zip'

const GAP = 5

/** Turned around x, then y, then z (degrees) */
function turned(positions: Float32Array, [ax, ay, az]: Vec3): Float32Array {
  const out = new Float32Array(positions)
  for (const [angle, i, j] of [[ax, 1, 2], [ay, 2, 0], [az, 0, 1]]) {
    if (!angle) continue
    const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]
    for (let k = 0; k < out.length; k += 3) {
      const [a, b] = [out[k + i], out[k + j]]
      out[k + i] = a * c - b * s
      out[k + j] = a * s + b * c
    }
  }
  return out
}

/**
 * What a printer needs of a model: without bought parts, each part turned as it is printed, in rows next to each other on the plate.
 * A model of one part without a turn stays where it is.
 */
export function onPlate<I extends Pick<ModelPartInfo, 'bought' | 'print'>>(parts: MeshPart[], infos: I[]): { parts: MeshPart[]; infos: I[] } {
  const own = parts.map((part, i) => ({ part, info: infos[i] })).filter((x) => !x.info.bought)
  const list = own.length ? own : parts.map((part, i) => ({ part, info: infos[i] }))
  if (parts.length === 1 && !list[0].info.print) return { parts, infos }
  const lying = list.map(({ part, info }, i) => {
    const positions = info.print ? turned(part.positions, info.print) : new Float32Array(part.positions)
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let k = 0; k < positions.length; k++) {
      min[k % 3] = Math.min(min[k % 3], positions[k])
      max[k % 3] = Math.max(max[k % 3], positions[k])
    }
    return { i, positions, min, w: max[0] - min[0] + GAP, d: max[1] - min[1] + GAP }
  })
  const width = Math.max(...lying.map((x) => x.w), Math.sqrt(lying.reduce((n, x) => n + x.w * x.d, 0)) * 1.15)
  let [x, y, row] = [0, 0, 0]
  for (const p of [...lying].sort((a, b) => b.d - a.d)) {
    if (x && x + p.w > width) [x, y, row] = [0, y + row, 0]
    for (let k = 0; k < p.positions.length; k += 3) {
      p.positions[k] += x - p.min[0]
      p.positions[k + 1] += y - p.min[1]
      p.positions[k + 2] -= p.min[2]
    }
    x += p.w
    row = Math.max(row, p.d)
  }
  return { parts: lying.map((p) => ({ ...list[p.i].part, positions: p.positions })), infos: list.map((p) => p.info) }
}

export function stlFile(parts: MeshPart[]): Buffer {
  const count = parts.reduce((n, p) => n + p.indices.length / 3, 0)
  const b = Buffer.alloc(84 + count * 50)
  b.write('unit mm', 0, 'ascii')
  b.writeUInt32LE(count, 80)
  let o = 84
  for (const { positions: v, indices } of parts)
    for (let i = 0; i < indices.length; i += 3) {
      const [a, c, d] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3]
      const [ux, uy, uz] = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]]
      const [wx, wy, wz] = [v[d] - v[a], v[d + 1] - v[a + 1], v[d + 2] - v[a + 2]]
      const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]
      const len = Math.hypot(n[0], n[1], n[2]) || 1
      for (const x of n) o = b.writeFloatLE(x / len, o)
      for (const k of [a, c, d]) for (let j = 0; j < 3; j++) o = b.writeFloatLE(v[k + j], o)
      o += 2
    }
  return b
}

/** Every face of the CAD mesh has its own corner points; printing software needs one closed body, so equal points become one. */
export function weld(p: Pick<MeshPart, 'positions' | 'indices'>): { points: [number, number, number][]; triangles: [number, number, number][] } {
  const index = new Map<string, number>()
  const points: [number, number, number][] = []
  const map = new Uint32Array(p.positions.length / 3)
  for (let i = 0; i < map.length; i++) {
    const q = [0, 1, 2].map((k) => Math.round(p.positions[i * 3 + k] * 1e4) / 1e4 + 0) as [number, number, number]
    const key = q.join()
    let at = index.get(key)
    if (at === undefined) {
      at = points.push(q) - 1
      index.set(key, at)
    }
    map[i] = at
  }
  const triangles: [number, number, number][] = []
  for (let i = 0; i < p.indices.length; i += 3) {
    const f: [number, number, number] = [map[p.indices[i]], map[p.indices[i + 1]], map[p.indices[i + 2]]]
    if (f[0] !== f[1] && f[1] !== f[2] && f[0] !== f[2]) triangles.push(f)
  }
  return { points, triangles }
}

const esc = (s: string): string => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function threeMfFile(parts: MeshPart[], infos: Pick<ModelPartInfo, 'name' | 'color'>[]): Buffer {
  const objects = parts.map((p, i) => {
    const { points, triangles } = weld(p)
    return (
      `<object id="${i + 2}" type="model" name="${esc(infos[i].name)}" pid="1" pindex="${i}"><mesh><vertices>` +
      points.map((v) => `<vertex x="${v[0]}" y="${v[1]}" z="${v[2]}"/>`).join('') +
      '</vertices><triangles>' +
      triangles.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`).join('') +
      '</triangles></mesh></object>'
    )
  })
  const materials = infos.map((x) => `<base name="${esc(x.name)}" displaycolor="${x.color.toUpperCase()}FF"/>`).join('')
  const model =
    '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">' +
    `<resources><basematerials id="1">${materials}</basematerials>${objects.join('')}</resources><build>${parts.map((_, i) => `<item objectid="${i + 2}"/>`).join('')}</build></model>`
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from(`${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`) },
    { name: '_rels/.rels', data: Buffer.from(`${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`) },
    { name: '3D/3dmodel.model', data: Buffer.from(model) }
  ])
}
