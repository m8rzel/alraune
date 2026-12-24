// How the everyday things look. Sizes and origins match their bodies in things.ts.
import { CanvasTexture, Color, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Shape } from 'three'
import type { SceneObject } from '@shared/model-scene'
import type { Vec3 } from '@shared/model3d'
import { ball, group, lathe, material, mesh, pill, ring, rod, roundBox, smooth, tube, wrap } from './build'
import type { Primitive } from './shapes'
import { cloth, label, random, rough, wood } from './textures'
import { DEFAULT_MASS, sizeOf, thingShapes } from './things'

const H = Math.PI / 2
const darker = (c: string, k: number): string => `#${new Color(c).lerp(new Color('#000'), k).getHexString()}`

/** Outline standing in the picture plane (x, z), thickness along y; its middle at y = 0 */
function slab(draw: (s: Shape) => void, thick: number, round: number): ReturnType<typeof smooth> {
  const s = new Shape()
  draw(s)
  const g = new ExtrudeGeometry(s, { depth: thick - 2 * round, bevelEnabled: true, bevelSize: round, bevelOffset: -round, bevelThickness: round, bevelSegments: 8, curveSegments: 20 })
  g.translate(0, 0, round - thick / 2).rotateX(H)
  g.computeVertexNormals()
  return smooth(g, 0.4)
}

/** Shape of a pack: round shoulders on top, small corners below */
const pack = (w: number, h: number, shoulder: number, foot: number) => (s: Shape): void => {
  const x = w / 2
  s.moveTo(-x + foot, -h)
  s.lineTo(x - foot, -h)
  s.quadraticCurveTo(x, -h, x, -h + foot)
  s.lineTo(x * 0.96, -shoulder)
  s.bezierCurveTo(x * 0.94, -shoulder * 0.4, x * 0.6, 0, 0, 0)
  s.bezierCurveTo(-x * 0.6, 0, -x * 0.94, -shoulder * 0.4, -x * 0.96, -shoulder)
  s.lineTo(-x, -h + foot)
  s.quadraticCurveTo(-x, -h, -x + foot, -h)
}

function backpack(color: string): Group {
  const c = cloth(color)
  const body = material({ surface: c, rough: 0.92, bump: 1.4 })
  const leather = material({ surface: rough('#5a3426', 0.05), rough: 0.62, bump: 0.8 })
  const dark = material({ color: darker(color, 0.72), rough: 0.6 })
  const g = group(
    mesh(wrap(slab(pack(284, 402, 150, 42), 134, 46), [50, 50]), body, [0, -35, -40]),
    // Leather base
    mesh(wrap(slab(pack(292, 96, 12, 40), 144, 44), [160, 160]), leather, [0, -35, -351]),
    // Front pocket with flap and tab
    mesh(wrap(slab(pack(224, 168, 36, 30), 62, 24), [50, 50]), body, [0, -100, -238]),
    mesh(tube([[-104, -128, -258], [-60, -133, -254], [0, -134, -253], [60, -133, -254], [104, -128, -258]], 2.6), dark),
    mesh(roundBox(9, 4, 40, 2), leather, [62, -137, -274]),
    // Main zip runs over the shoulders
    mesh(tube([[-134, -78, -300], [-131, -80, -190], [-112, -82, -105], [-62, -84, -62], [0, -85, -52], [62, -84, -62], [112, -82, -105], [131, -80, -190], [134, -78, -300]], 2.8), dark),
    mesh(roundBox(8, 5, 34, 2), leather, [96, -88, -112], [0, 0.5, 0]),
    // Carrying loop
    mesh(tube([[-24, 0, -52], [-26, 0, -30], [-20, 0, -8], [0, 0, 4], [20, 0, -8], [26, 0, -30], [24, 0, -52]], 5), leather)
  )
  for (const x of [-72, 72]) g.add(mesh(tube([[x * 0.6, 24, -60], [x, 44, -110], [x * 1.15, 50, -210], [x * 1.3, 38, -330], [x * 1.35, 24, -390]], 9), body))
  return g
}

function bag(color: string): Group {
  const c = material({ surface: cloth(color), rough: 0.95, bump: 1.6 })
  const g = group(mesh(wrap(slab(pack(340, 362, 10, 24), 88, 24), [60, 60]), c, [0, 0, -109]))
  for (const y of [14, -14]) g.add(mesh(tube([[-72, y, -130], [-73, y, -80], [-60, y, -22], [0, y, 4], [60, y, -22], [73, y, -80], [72, y, -130]], 5), c))
  return g
}

function headphones(color: string): Group {
  const shell = material({ color, rough: 0.35, coat: 0.4 })
  const pad = material({ surface: rough('#26262a', 0.05), rough: 0.8 })
  const metal = material({ color: '#c9ccd2', rough: 0.28, metal: 1 })
  const g = group(mesh(ring(78, 6.5, Math.PI).rotateX(H), shell, [0, 0, -72]), mesh(ring(72, 5, Math.PI * 0.6).rotateZ(Math.PI * 0.2).rotateX(H), pad, [0, 0, -71]))
  for (const s of [1, -1]) {
    g.add(
      mesh(rod(3, 40), metal, [78 * s, 0, -78]),
      mesh(rod(37, 16).rotateY(H), shell, [86 * s, 0, -100]),
      mesh(ring(27, 11).rotateY(H), pad, [70 * s, 0, -100]),
      mesh(rod(24, 3).rotateY(H), metal, [94.6 * s, 0, -100])
    )
  }
  return g
}

function keys(): Group {
  const steel = material({ color: '#c4c7cc', rough: 0.3, metal: 1 })
  const brass = material({ color: '#c9a44e', rough: 0.32, metal: 1 })
  const key = (m: MeshStandardMaterial): Group => group(mesh(rod(11, 2.6).rotateX(H), m, [0, 0, -10]), mesh(roundBox(8, 2.2, 38, 0.6), m, [0, 0, -36]), ...[0, 1, 2].map((i) => mesh(roundBox(3, 2, 3, 0.3), m, [4.5, 0, -40 - i * 5])))
  const a = key(steel)
  a.position.set(-4, -2, -26)
  const b = key(brass)
  b.position.set(7, 2, -25)
  b.rotation.y = -0.15
  return group(mesh(ring(14, 1.5).rotateX(H), steel, [0, 0, -12.5]), a, b, mesh(roundBox(16, 5, 30, 2.5), material({ surface: rough('#b5432f', 0.05), rough: 0.6 }), [-14, 1, -40], [0, 0.4, 0]))
}

function weight(kg: number): Group {
  const shape = thingShapes({ name: '', prop: 'weight', at: [0, 0, 0], mass: kg })[1] as Primitive & { type: 'cylinder' }
  const { r, h } = shape
  const iron = material({ surface: rough('#3b3e45', 0.08), rough: 0.5, metal: 0.65 })
  const steel = material({ color: '#b9bcc2', rough: 0.3, metal: 1 })
  const g = group(mesh(lathe([[0, -h / 2], [r - 3, -h / 2], [r, -h / 2 + 3], [r, h / 2 - 5], [r - 5, h / 2], [r * 0.3, h / 2 + 4], [0, h / 2 + 4]]), iron, shape.at as Vec3), mesh(ring(18, 4).rotateX(H), steel, [0, 0, -14]))
  const sign = new Mesh(new PlaneGeometry(1, 1, 16, 1), new MeshStandardMaterial({ map: label(`${kg} kg`, '#f5f5f2', '#b23a2a'), roughness: 0.6 }))
  // Bend the label around the front
  const p = sign.geometry.getAttribute('position')
  const [w, tall] = [1.5, r * 0.75]
  for (let i = 0; i < p.count; i++) {
    const a = p.getX(i) * w
    p.setXYZ(i, Math.sin(a) * (r + 0.4), -Math.cos(a) * (r + 0.4), p.getY(i) * tall)
  }
  sign.geometry.computeVertexNormals()
  sign.position.set(0, 0, shape.at![2])
  sign.receiveShadow = true
  return g.add(sign)
}

function mug(color: string): Group {
  const c = material({ color, rough: 0.28, coat: 0.7 })
  return group(
    mesh(lathe([[0, 0], [34, 0], [39, 2], [41.5, 8], [41.5, 92], [40.5, 94.5], [38.5, 94.5], [37.5, 92], [37, 9], [30, 5], [0, 5]], 64), c),
    mesh(ring(25, 5.6, Math.PI * 1.24).rotateZ(-Math.PI * 0.62).rotateX(H), c, [44, 0, 50]),
    mesh(rod(37, 0.6), material({ color: '#3a2012', rough: 0.15 }), [0, 0, 80])
  )
}

function plant(color: string): Group {
  const pot = material({ surface: rough(color, 0.05), rough: 0.85, bump: 1 })
  const g = group(
    mesh(lathe([[0, 0], [44, 0], [47, 3], [57, 96], [60, 98], [60, 106], [54, 106], [52, 90], [0, 90]]), pot),
    mesh(rod(52, 2), material({ surface: rough('#3a2a20', 0.2), rough: 1, bump: 4 }), [0, 0, 91])
  )
  const rnd = random(4)
  const leaf = new Shape()
  leaf.moveTo(0, 0)
  leaf.bezierCurveTo(20, 24, 20, 70, 0, 112)
  leaf.bezierCurveTo(-20, 70, -20, 24, 0, 0)
  for (let i = 0; i < 15; i++) {
    const geo = new ExtrudeGeometry(leaf, { depth: 0.6, bevelEnabled: false, curveSegments: 10 })
    const p = geo.getAttribute('position')
    // Fold along the middle, tip bends down
    for (let k = 0; k < p.count; k++) p.setZ(k, p.getZ(k) + Math.abs(p.getX(k)) * 0.35 - (p.getY(k) / 112) ** 2 * 26)
    geo.computeVertexNormals()
    const m = material({ color: ['#3f7a42', '#4d8c49', '#35693d'][i % 3], rough: 0.5 })
    m.side = DoubleSide
    const o = mesh(geo, m)
    const holder = new Group()
    o.rotation.x = 0.35 + rnd() * 0.75
    const k = 0.75 + rnd() * 0.65
    o.scale.setScalar(k)
    o.position.z = 88 + rnd() * 26
    holder.add(o)
    // Shape lies in x y: stand it up first, then turn it around the pot
    o.rotation.x = H - o.rotation.x
    holder.rotation.z = (i / 15) * Math.PI * 2 * 2.4 + rnd() * 0.4
    g.add(holder)
  }
  return g
}

function book(s: number[], color: string): Group {
  const [w, d, h] = s
  const cover = material({ surface: rough(color, 0.05), rough: 0.65 })
  const t = Math.min(2.5, h / 6)
  return group(
    mesh(roundBox(w, d, t, 0.8), cover, [0, 0, t / 2]),
    mesh(roundBox(w, d, t, 0.8), cover, [0, 0, h - t / 2]),
    mesh(roundBox(t, d, h, 0.8), cover, [-w / 2 + t / 2, 0, h / 2]),
    mesh(roundBox(w - 8, d - 8, h - 2 * t, 0.3), material({ color: '#efe9da', rough: 0.95 }), [-1, 0, h / 2])
  )
}

function phone(s: number[], color: string): Group {
  const [w, d, h] = s
  const screen = new Mesh(new PlaneGeometry(w - 6, h - 6), new MeshStandardMaterial({ map: wallpaper(), roughness: 0.12, emissive: '#ffffff', emissiveMap: wallpaper(), emissiveIntensity: 0.35 }))
  screen.rotation.x = H
  screen.position.set(0, -d / 2 - 0.15, h / 2)
  return group(mesh(roundBox(w, h, d, Math.min(3, d / 3)).rotateX(H), material({ color, rough: 0.3, metal: 0.7 }), [0, 0, h / 2]), screen)
}

function wallpaper(): CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 148
  c.height = 304
  const g = c.getContext('2d')!
  const f = g.createLinearGradient(0, 0, 148, 304)
  f.addColorStop(0, '#3b5b8c')
  f.addColorStop(0.55, '#c77b6a')
  f.addColorStop(1, '#efc48a')
  g.fillStyle = f
  g.fillRect(0, 0, 148, 304)
  g.fillStyle = '#fff'
  g.font = '300 40px system-ui, sans-serif'
  g.textAlign = 'center'
  g.fillText('10:24', 74, 76)
  return new CanvasTexture(c)
}

const COLORS: Partial<Record<SceneObject['prop'], string>> = { backpack: '#b8862f', bag: '#d9ccb0', headphones: '#e8e6e1', mug: '#e9e4d8', bottle: '#2f6f73', book: '#33557a', phone: '#2c2d31', plant: '#b9674a', ball: '#c2452f', box: '#b98d5c', board: '#c79a63', rod: '#d3b27c', custom: '#8d99a8' }

export function thingView(o: SceneObject): Group {
  const color = o.color ?? COLORS[o.prop] ?? '#8d99a8'
  const s = sizeOf(o)
  switch (o.prop) {
    case 'backpack':
      return backpack(color)
    case 'bag':
      return bag(color)
    case 'headphones':
      return headphones(color)
    case 'keys':
      return keys()
    case 'weight':
      return weight(o.mass ?? DEFAULT_MASS.weight)
    case 'hammer': {
      const steel = material({ color: '#8f949c', rough: 0.32, metal: 0.95 })
      return group(
        mesh(roundBox(70, 26, 26, 3), steel, [-10, 0, 13.5]),
        mesh(rod(14, 22).rotateY(H), steel, [47, 0, 13.5]),
        mesh(roundBox(24, 26, 12, 3), steel, [-46, 0, 13.5]),
        mesh(wrap(pill(12.5, 250), [220, 60]), material({ surface: wood('#c58f55', 1), rough: 0.55 }), [0, 0, -123])
      )
    }
    case 'screwdriver': {
      const grip = material({ color: o.color ?? '#c8372d', rough: 0.4, coat: 0.3 })
      return group(mesh(lathe([[0, 0], [9, 0], [10, 14], [15, 26], [15, 84], [12, 96], [0, 100]], 8), grip), mesh(rod(3.2, 122), material({ color: '#c9ccd2', rough: 0.25, metal: 1 }), [0, 0, -57]))
    }
    case 'mug':
      return mug(color)
    case 'bottle':
      return group(
        mesh(lathe([[0, 0], [32, 0], [36, 5], [36, 158], [33, 172], [17, 186], [15, 196], [15, 208], [0, 208]]), material({ color, rough: 0.35, metal: 0.35, coat: 0.5 })),
        mesh(lathe([[0, 206], [17, 206], [17, 236], [15, 240], [0, 240]]), material({ color: '#c9ccd2', rough: 0.3, metal: 1 }))
      )
    case 'plant':
      return plant(color)
    case 'book':
      return book(s, color)
    case 'phone':
      return phone(s, color)
    case 'ball':
      return group(mesh(ball(s[0] / 2), material({ surface: rough(color, 0.04), rough: 0.6 }), [0, 0, s[0] / 2]))
    case 'rod':
      return group(mesh(wrap(rod(s[0] / 2, s[1]).rotateY(H), [300, 90]), o.color ? material({ color, rough: 0.4, metal: 0.25 }) : material({ surface: wood(color, 1), rough: 0.6 })))
    case 'board':
      return group(mesh(wrap(roundBox(s[0], s[1], s[2], 1.5), [900, 300]), material({ surface: wood(color, 3), rough: 0.6 }), [0, 0, s[2] / 2]))
    case 'box': {
      const [w, d, h] = s
      const card = material({ surface: rough(color, 0.04), rough: 0.95, bump: 0.6 })
      return group(mesh(roundBox(w, d, h, 1.5), card, [0, 0, h / 2]), mesh(roundBox(Math.min(50, w / 4), d + 0.8, h + 0.8, 1.6), material({ color: '#d8c39a', rough: 0.3 }), [0, 0, h / 2]))
    }
    default:
      return group(...thingShapes(o).map((p, i) => primitiveView(p, o.shapes?.[i]?.color ?? color)))
  }
}

export function primitiveView(p: Primitive, color: string): Mesh {
  const g = p.type === 'box' ? roundBox(...p.size, p.round ?? Math.min(2, Math.min(...p.size) / 8)) : p.type === 'sphere' ? ball(p.r) : p.type === 'cylinder' ? rod(p.r, p.h) : p.type === 'capsule' ? pill(p.r, p.h) : ring(p.r, p.tube)
  const m = mesh(g, material({ color, rough: 0.55 }), p.at)
  if (p.turn) m.quaternion.set(...p.turn)
  return m
}

