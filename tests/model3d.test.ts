// 3D models without the kernel: page format, picking, the check of the builder's answer, downloads, translations
import { describe, expect, it } from 'vitest'
import { gzipSync, gunzipSync } from 'node:zlib'
import { nearestOnSegment, onCircle } from '../src/cad/pick'
import { parseBuildAnswer } from '../src/main/cad/answer'
import { downloadOptions } from '../src/shared/download'
import { editSource, isModelHead, modelPage, packGeometry, readModelData, readModelInfo, unpackGeometry, type ModelGeometry, type ModelInfo } from '../src/shared/model3d'

const info: ModelInfo = {
  format: 1,
  unit: 'mm',
  title: 'Winkel <b> & "Co"',
  source: "// </script><script>alert(1)</script>\u2028\nreturn box(10, 10, 10)",
  size: [10, 10, 10],
  min: [0, 0, 0],
  volume: 1000,
  area: 600,
  parts: [{ name: 'Teil', color: '#8899aa', volume: 1000, area: 600, size: [10, 10, 10], solids: 1, valid: true }],
  warnings: []
}
const geometry: ModelGeometry = {
  parts: [{ positions: new Float32Array([0, 0, 0, 1.5, 0, 0, 0, 2.5, 0]), normals: new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127]), indices: new Uint32Array([0, 1, 2]), edges: new Float32Array([0, 0, 0, 1.5, 0, 0]) }],
  circles: [{ c: [1, 2, 3], n: [0, 0, 1], r: 4 }],
  drawing: '<svg>Ø 8 ü</svg>'
}

describe('model page', () => {
  it('geometry survives packing, also from an unaligned buffer', () => {
    const packed = packGeometry(geometry)
    const shifted = new Uint8Array(packed.length + 1)
    shifted.set(packed, 1)
    expect(unpackGeometry(shifted.subarray(1))).toEqual(geometry)
    expect(() => unpackGeometry(new Uint8Array(20))).toThrow('Not a model')
  })

  it('source and mesh come back unchanged; text of the model cannot leave its script tag', () => {
    const data = gzipSync(packGeometry(geometry)).toString('base64')
    const html = modelPage(info, data, 'dmlld2Vy')
    expect(isModelHead(html)).toBe(true)
    expect(html).not.toContain('alert(1)</script>')
    expect(html).toContain('<title>Winkel &lt;b&gt; &amp; &quot;Co&quot;</title>')
    expect(readModelInfo(html)).toEqual(info)
    expect(unpackGeometry(gunzipSync(Buffer.from(readModelData(html)!, 'base64')))).toEqual(geometry)
  })

  it('other pages are no models', () => {
    expect(readModelInfo('<!DOCTYPE html><p>alraune-model')).toBeNull()
    expect(isModelHead('<!DOCTYPE html>' + ' '.repeat(700) + '<meta name="alraune-model" content="1">')).toBe(false)
  })

  it('edits need exactly one place and take $ literally', () => {
    expect(editSource('a = 1; b = 2', [{ old_text: 'a = 1', new_text: '$& = 3' }])).toBe('$& = 3; b = 2')
    expect(() => editSource('x x', [{ old_text: 'x', new_text: 'y' }])).toThrow('Edit 1: old_text occurs 2 times')
    expect(() => editSource('x', [{ old_text: '', new_text: 'y' }])).toThrow('0 times')
  })
})

describe('picking', () => {
  it('nearest point stays on the segment', () => {
    expect(nearestOnSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toEqual({ d: 3, k: 0.5 })
    expect(nearestOnSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toEqual({ d: 5, k: 1 })
  })
  it('a point belongs to a circle only on its rim and in its plane', () => {
    const c = { c: [0, 0, 5] as [number, number, number], n: [0, 0, 1] as [number, number, number], r: 4 }
    expect(onCircle([4, 0, 5], c, 0.1)).toBe(true)
    expect(onCircle([3, 0, 5], c, 0.1)).toBe(false)
    expect(onCircle([4, 0, 6], c, 0.1)).toBe(false)
  })
})

describe('answer of the builder', () => {
  const { size, min, volume, area, parts, warnings } = info
  const result = { size, min, volume, area, parts, warnings, sizes: [], logs: [], data: 'QUJD' }
  it('accepts a proper result and an error', () => {
    expect(parseBuildAnswer({ ok: true, result })).toEqual({ ok: true, result })
    expect(parseBuildAnswer({ ok: false, error: 'x'.repeat(5000) })).toEqual({ ok: false, error: 'x'.repeat(2000) })
  })
  it('refuses everything else', () => {
    const bad = [null, 'x', { ok: true }, { ok: true, result: { ...result, data: '</script>' } }, { ok: true, result: { ...result, data: '' } }, { ok: true, result: { ...result, volume: NaN } }, { ok: true, result: { ...result, parts: [{ ...parts[0], color: 'red;}' }] } }]
    for (const b of bad) expect(parseBuildAnswer(b)).toEqual({ ok: false, error: 'The build returned an unusable result.' })
  })
})

it('models offer CAD and print files, normal pages do not', () => {
  expect(downloadOptions('html', false, true).map((o) => o.format)).toEqual(['step', '3mf', 'stl', 'pdf', 'png', 'html'])
  expect(downloadOptions('html', false).map((o) => o.format)).not.toContain('step')
})
