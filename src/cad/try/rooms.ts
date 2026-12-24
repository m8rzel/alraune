// The rooms: walls, table and what stands around. The middle (x from −250 to 450 at the wall, the front of the table) stays free
// for the model. Coordinates as in things.ts: wall = plane y = 0, table top z = 0, viewer at negative y.
import { CircleGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, type BufferGeometry, type Object3D } from 'three'
import type { RoomName } from '@shared/model-scene'
import { ball, group, lathe, material, mesh, pill, ring, rod, roundBox, tube, wrap } from './build'
import { brick, random, rough, stone, tiles, wood, type Surface } from './textures'
import { ROOM_SHAPES } from './things'
import { thingView } from './things-view'

type V3 = [number, number, number]
const H = Math.PI / 2

export interface RoomView {
  node: Group
  /** Color behind everything */
  sky: string
  /** Light: strength of the surroundings, direction the sun or lamp comes from */
  ambient: number
  sun: { from: V3; strength: number; color: string }
}

function flat(w: number, h: number, s: Surface, tile: [number, number], look: { rough?: number; bump?: number; color?: string } = {}): Mesh {
  const g = new PlaneGeometry(w, h)
  const uv = g.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / tile[0], (uv.getY(i) * h) / tile[1])
  const m = new Mesh(g, material({ surface: s, rough: look.rough ?? 0.9, bump: look.bump, color: look.color }))
  m.receiveShadow = true
  return m
}

const wallOf = (s: Surface, tile: [number, number], floor: number, bump = 2): Mesh => {
  const m = flat(6000, 3000, s, tile, { bump })
  m.rotation.x = H
  m.position.set(0, 0, floor + 1500)
  return m
}
const floorOf = (s: Surface, tile: [number, number], z: number, look: { rough?: number; bump?: number } = {}): Mesh => {
  const m = flat(6000, 5000, s, tile, look)
  m.position.set(0, -2500, z)
  return m
}

function tableOf(room: RoomName, top: Surface, tile: [number, number], look: { rough?: number; coat?: number; round?: number }): Mesh {
  const t = ROOM_SHAPES[room].table!
  const w = t.left + t.right
  return mesh(wrap(roundBox(w, t.depth, t.thick, look.round ?? 3), tile), material({ surface: top, rough: look.rough ?? 0.5, coat: look.coat, bump: 0.6 }), [(t.right - t.left) / 2, -t.depth / 2, -t.thick / 2])
}

/** Many equal small things (holes, handles) as one draw call */
function many(g: BufferGeometry, m: MeshStandardMaterial, at: V3[]): InstancedMesh {
  const o = new InstancedMesh(g, m, at.length)
  at.forEach((p, i) => o.setMatrixAt(i, new Matrix4().makeTranslation(...p)))
  return o
}

const steel = (): MeshStandardMaterial => material({ color: '#b4b8bf', rough: 0.35, metal: 0.95 })
const plastic = (color: string): MeshStandardMaterial => material({ color, rough: 0.45 })

function pliers(color: string): Group {
  const s = steel()
  const c = plastic(color)
  return group(
    mesh(roundBox(20, 10, 34, 5), s, [0, 0, -18]),
    mesh(roundBox(12, 9, 34, 4), s, [0, 0, 8]),
    mesh(tube([[-5, 0, -30], [-15, 0, -62], [-17, 0, -105], [-11, 0, -150]], 7), c),
    mesh(tube([[5, 0, -30], [15, 0, -62], [17, 0, -105], [11, 0, -150]], 7), c)
  )
}
function screwdriverUp(color: string, k = 1): Group {
  const g = group(mesh(lathe([[0, 0], [9, 0], [10, 12], [14, 24], [14, 78], [10, 92], [0, 95]], 10), plastic(color)), mesh(rod(3, 110), steel(), [0, 0, -54]))
  g.scale.setScalar(k)
  return g
}
function clamp(): Group {
  const dark = material({ color: '#2b2d31', rough: 0.5, metal: 0.4 })
  return group(
    mesh(roundBox(16, 7, 330, 1), steel(), [0, 0, -165]),
    mesh(roundBox(92, 24, 26, 4), dark, [36, 0, -12]),
    mesh(roundBox(92, 24, 30, 4), dark, [36, 0, -120]),
    mesh(rod(6, 90), steel(), [70, 0, -150]),
    mesh(rod(13, 100), plastic('#b3372c'), [70, 0, -215])
  )
}
function spool(color: string, r: number, w: number): Mesh {
  return mesh(lathe([[r * 0.6, -w / 2], [r, -w / 2], [r, w / 2], [r * 0.6, w / 2], [r * 0.6, -w / 2]]).rotateX(H), material({ color, rough: 0.5 }))
}
function level(): Group {
  const g = group(mesh(roundBox(420, 24, 56, 3), material({ color: '#d9a92e', rough: 0.4 })))
  for (const x of [-200, 200]) g.add(mesh(roundBox(22, 26, 60, 3), plastic('#26272b'), [x, 0, 0]))
  for (const x of [-110, 0, 110]) g.add(mesh(roundBox(46, 26, 26, 6), material({ color: '#c7e04a', rough: 0.2 }), [x, 0, 6]))
  return g
}

function pegboard(): Group {
  const [w, h] = [980, 860]
  const g = new Group()
  const board = mesh(wrap(roundBox(w, 9, h, 1), [700, 700]), material({ surface: rough('#cda06a', 0.05), rough: 0.75, bump: 0.5 }), [0, -18, 0])
  g.add(board)
  const holes: V3[] = []
  for (let x = -w / 2 + 34; x < w / 2 - 20; x += 25.4) for (let z = -h / 2 + 34; z < h / 2 - 20; z += 25.4) holes.push([x, -23.2, z])
  g.add(many(new CircleGeometry(3, 10).rotateX(H), new MeshStandardMaterial({ color: '#4d3820', roughness: 1 }), holes))
  const frame = material({ surface: wood('#b98650', 1, 8), rough: 0.6 })
  for (const [fw, fh, x, z] of [[w + 56, 30, 0, h / 2 + 13], [w + 56, 30, 0, -h / 2 - 13], [30, h, -w / 2 - 13, 0], [30, h, w / 2 + 13, 0]]) g.add(mesh(wrap(roundBox(fw, 34, fh, 3), fw > fh ? [600, 200] : [200, 600]), frame, [x, -17, z]))
  const put = (o: Object3D, x: number, z: number, y = -40, turn = 0): void => {
    o.position.set(x, y, z)
    o.rotation.y = turn
    g.add(o)
  }
  // Hoses and cable at the right, clamps, tapes, level on top, pliers and screwdrivers below
  const red = material({ color: '#b8452f', rough: 0.45 })
  for (const [i, r] of [100, 106, 112, 104, 109].entries()) put(mesh(ring(r, 6).scale(0.82, 1.28, 1).rotateX(H), red), 330 + i * 1.6, 210, -34 - i * 8, i * 0.03)
  put(clamp(), 110, 392)
  put(clamp(), -5, 380)
  put(level(), -270, 340)
  for (const [i, c] of ['#2f6fb5', '#e8dcae', '#2b2b2e'].entries()) put(spool(c, 48 - i * 3, 40), -135, 210 - i * 108, -46)
  for (const [i, c] of ['#b3372c', '#2f5f9e', '#c8432f', '#d9a92e'].entries()) put(pliers(c), -20 + i * 62, -60, -36, (i % 2 ? 1 : -1) * 0.03)
  const rack = mesh(wrap(roundBox(270, 60, 18, 2), [500, 200]), frame, [-310, -52, -10])
  g.add(rack)
  for (let i = 0; i < 6; i++) put(screwdriverUp(['#c8372d', '#d9a92e', '#2b2b2e', '#c8372d', '#2f6fb5', '#d9a92e'][i], 0.85 + (i % 3) * 0.12), -420 + i * 44, 0, -56)
  const saw = group(mesh(wrap(roundBox(110, 22, 90, 12), [300, 100]), frame, [-170, 0, 0], [0, 0.25, 0]), mesh(roundBox(300, 2.5, 80, 1), steel(), [10, 0, 0], [0, 0.08, 0]))
  put(saw, -290, 130, -34, 0.04)
  const hammer = thingView({ name: '', prop: 'hammer', at: [0, 0, 0] })
  put(hammer, 250, -60, -44)
  const mallet = group(mesh(rod(34, 110).rotateY(H), plastic('#28292d'), [0, 0, 20]), mesh(wrap(rod(13, 270), [220, 60]), frame, [0, 0, -120]))
  put(mallet, 385, -70, -52)
  return g
}

function drawers(): Group {
  const red = material({ color: '#a8201f', rough: 0.35, coat: 0.6 })
  const g = group(mesh(roundBox(620, 460, 820, 10), red, [0, 0, 410]), mesh(roundBox(600, 440, 8, 3), material({ surface: rough('#232428', 0.1), rough: 0.95, bump: 1.5 }), [0, 0, 823]))
  const heights = [90, 90, 120, 160, 260]
  let z = 800
  for (const h of heights) {
    z -= h
    g.add(mesh(roundBox(580, 10, h - 12, 3), red, [0, -232, z + h / 2 - 6]), mesh(roundBox(540, 12, 16, 5), steel(), [0, -242, z + h - 26]))
  }
  return g
}

function shelfUnit(): Group {
  const m = material({ color: '#6c7178', rough: 0.55, metal: 0.4 })
  const g = new Group()
  for (const x of [-300, 300]) for (const y of [-190, 190]) g.add(mesh(roundBox(34, 34, 1900, 2), m, [x, y, 950]))
  const rnd = random(12)
  for (const z of [140, 640, 1140, 1640]) {
    g.add(mesh(roundBox(640, 420, 26, 2), m, [0, 0, z]))
    let x = -270
    while (x < 190) {
      const w = 130 + rnd() * 120
      const h = 120 + rnd() * 190
      g.add(mesh(roundBox(w, 300, h, 5), material({ color: ['#b98d5c', '#a9784a', '#2f5a86', '#b8862f', '#8d3a2c'][Math.floor(rnd() * 5)], rough: 0.85 }), [x + w / 2, rnd() * 20, z + 13 + h / 2]))
      x += w + 14
    }
  }
  return g
}

function drill(): Group {
  const teal = plastic('#1f7a78')
  const dark = plastic('#26272b')
  const g = group(mesh(rod(29, 125).rotateY(H), teal, [0, 0, 150]), mesh(rod(20, 44, 26).rotateY(H), dark, [-84, 0, 150]), mesh(rod(4, 60).rotateY(H), steel(), [-130, 0, 150]), mesh(pill(19, 74), teal, [28, 0, 85], [0, -0.16, 0]), mesh(roundBox(112, 68, 46, 9), dark, [36, 0, 23]))
  return g
}

function lamp(): Group {
  const m = material({ color: '#2d2f34', rough: 0.4, metal: 0.5 })
  const g = group(mesh(lathe([[0, 0], [85, 0], [85, 12], [78, 18], [0, 18]]), m), mesh(tube([[0, 0, 15], [-30, 0, 230], [-42, 0, 330]], 6), m), mesh(tube([[-42, 0, 330], [60, -20, 440], [150, -40, 485]], 6), m), mesh(ball(12), m, [-42, 0, 330]))
  const head = group(mesh(lathe([[14, 55], [20, 52], [68, 0], [70, 0], [22, 56], [14, 60]]), m), mesh(ball(24), new MeshStandardMaterial({ color: '#fff6df', emissive: '#ffe2ae', emissiveIntensity: 2.4 }), [0, 0, 18]))
  head.position.set(172, -46, 440)
  head.rotation.set(0.1, 0.35, 0)
  for (const c of head.children) c.castShadow = false
  return g.add(head)
}

function frameOnWall(w: number, h: number, colors: string[]): Group {
  const art = document.createElement('canvas')
  art.width = 200
  art.height = Math.round((200 * h) / w)
  const g = art.getContext('2d')!
  g.fillStyle = colors[0]
  g.fillRect(0, 0, art.width, art.height)
  g.fillStyle = colors[1]
  g.beginPath()
  g.arc(120, art.height * 0.4, 46, 0, 7)
  g.fill()
  g.fillStyle = colors[2]
  g.beginPath()
  g.ellipse(80, art.height * 0.92, 130, art.height * 0.3, -0.15, 0, 7)
  g.fill()
  const m = material({ rough: 0.8 })
  const t = rough('#fff').map.clone()
  t.image = art
  t.needsUpdate = true
  m.map = t
  const pic = new Mesh(new PlaneGeometry(w - 60, h - 60), m)
  pic.rotation.x = H
  pic.position.y = -20.5
  return group(mesh(wrap(roundBox(w, 18, h, 2), [500, 200]), material({ surface: wood('#a9784a', 1, 3), rough: 0.6 }), [0, -9, 0]), mesh(roundBox(w - 24, 14, h - 24, 0.5), material({ color: '#f4f1ea', rough: 0.95 }), [0, -12, 0]), pic)
}

const place = (o: Object3D, x: number, y: number, z: number, turn = 0): Object3D => {
  o.position.set(x, y, z)
  o.rotation.z = turn
  return o
}

function workshop(): RoomView {
  const { floor } = ROOM_SHAPES.workshop
  const g = group(wallOf(brick(), [1920, 1200], floor, 9), floorOf(stone('#7d7b77'), [900, 900], floor, { rough: 0.85 }), tableOf('workshop', wood('#c18c58', 6), [1100, 640], { rough: 0.5, coat: 0.15 }))
  const legs = material({ color: '#2c3947', rough: 0.5, metal: 0.4 })
  for (const x of [-1090, 460]) for (const y of [-600, -50]) g.add(mesh(roundBox(70, 60, 850, 4), legs, [x, y, -472]))
  g.add(mesh(roundBox(1540, 40, 90, 4), legs, [-315, -590, -95]))
  g.add(place(pegboard(), -780, 0, 620), place(drawers(), 900, -240, floor), place(shelfUnit(), -1720, -230, floor), place(drill(), -560, -250, 0, 0.5))
  // Outlet on the wall and cans on the table
  g.add(mesh(roundBox(80, 10, 125, 5), material({ color: '#f1efe9', rough: 0.4 }), [330, -5, 250]), mesh(roundBox(34, 14, 64, 4), material({ color: '#fbfaf6', rough: 0.35 }), [330, -7, 250]))
  const can = (c: string): Group => group(mesh(rod(44, 110), material({ color: c, rough: 0.3, metal: 0.4 }), [0, 0, 55]), mesh(ring(43, 2.5), steel(), [0, 0, 110]))
  g.add(place(can('#d9a92e'), -1010, -140, 0), place(can('#3a6ea5'), -905, -120, 0), place(can('#e6e2d8'), -960, -235, 0))
  return { node: g, sky: '#8f8a82', ambient: 0.41, sun: { from: [-0.55, -0.9, 0.95], strength: 2.7, color: '#fff1dc' } }
}

function desk(): RoomView {
  const { floor } = ROOM_SHAPES.desk
  const g = group(wallOf(rough('#dfe3df', 0.02), [900, 900], floor, 0.8), floorOf(wood('#9c7550', 7, 6), [1600, 1000], floor), tableOf('desk', wood('#d6b083', 5), [1500, 800], { rough: 0.42, coat: 0.2, round: 5 }))
  for (const x of [-800, 800]) for (const y of [-660, -60]) g.add(mesh(rod(22, 715, 16), material({ color: '#2d2f34', rough: 0.4, metal: 0.4 }), [x, y, -385]))
  g.add(place(lamp(), -560, -190, 0), place(thingView({ name: '', prop: 'plant', at: [0, 0, 0] }), 640, -160, 0), place(frameOnWall(420, 560, ['#e9d8c0', '#c8643c', '#3f5b52']), -330, 0, 620), place(frameOnWall(300, 400, ['#d5dfe0', '#e3b04b', '#2f5d73']), 480, 0, 660))
  let z = 0
  for (const [i, c] of ['#33557a', '#b0603c', '#d9cfb8', '#43655a'].entries()) {
    const h = [28, 20, 34, 18][i]
    g.add(place(thingView({ name: '', prop: 'book', at: [0, 0, 0], size: [160 - i * 8, 225 - i * 12, h], color: c }), 470, -190, z, 0.1 - i * 0.09))
    z += h
  }
  const cup = group(mesh(lathe([[0, 0], [39, 0], [41, 95], [38, 95], [36, 3], [0, 3]]), material({ surface: rough('#c9c5bb'), rough: 0.7 })))
  for (const [i, c] of ['#d9a92e', '#2f5f9e', '#b3372c', '#2b2b2e'].entries()) cup.add(mesh(rod(3.6, 175), plastic(c), [-14 + i * 9, (i % 2) * 14 - 7, 92], [(i % 2 ? -1 : 1) * 0.1, (i - 1.5) * 0.11, 0]))
  g.add(place(cup, -390, -130, 0))
  return { node: g, sky: '#cfd4d0', ambient: 0.54, sun: { from: [-0.8, -0.7, 0.9], strength: 2.4, color: '#fff3e2' } }
}

function kitchen(): RoomView {
  const { floor } = ROOM_SHAPES.kitchen
  const g = group(wallOf(rough('#e9e5db', 0.02), [900, 900], floor, 0.8), floorOf(tiles('#8b8780', '#6d6a64', 3, 3), [1500, 1500], floor, { rough: 0.6 }), tableOf('kitchen', stone('#4c4d50'), [600, 600], { rough: 0.25, coat: 0.5 }))
  const splash = flat(2800, 640, tiles('#eef1ee', '#b9b8b2'), [600, 600], { rough: 0.18, bump: 3 })
  splash.rotation.x = H
  splash.position.set(0, -4, 320)
  g.add(splash)
  const front = material({ color: '#3d5a55', rough: 0.5 })
  for (let x = -1100; x <= 1100; x += 550) g.add(mesh(roundBox(540, 20, 760, 3), front, [x, -590, -430]), mesh(rod(6, 160).rotateY(H), material({ color: '#c9a44e', rough: 0.3, metal: 1 }), [x, -612, -90]))
  const shelf = material({ surface: wood('#b98650', 1, 9), rough: 0.55 })
  g.add(mesh(wrap(roundBox(900, 200, 30, 2), [900, 250]), shelf, [-820, -100, 700]))
  const glass = material({ color: '#e6f0ee', rough: 0.08, clear: 0.62, coat: 1 })
  for (const [i, c] of ['#d9b06a', '#7a4a2b', '#e7dcc4', '#a33d26'].entries()) {
    const jar = group(mesh(rod(48, 130), glass, [0, 0, 65]), mesh(rod(44, 60 + i * 14), material({ color: c, rough: 0.95 }), [0, 0, 34 + i * 7]), mesh(rod(49, 20), shelf, [0, 0, 140]))
    g.add(place(jar, -1180 + i * 130, -100, 715))
  }
  for (const [i, c] of ['#c2452f', '#e9e4d8', '#33557a'].entries()) g.add(place(thingView({ name: '', prop: 'mug', at: [0, 0, 0], color: c }), -620 + i * 120, -100, 715, 0.5))
  const board = mesh(wrap(roundBox(280, 24, 400, 12), [500, 160]), shelf, [-560, -50, 197], [-0.12, 0, 0])
  g.add(board, place(thingView({ name: '', prop: 'plant', at: [0, 0, 0], color: '#e9e4d8' }), 760, -170, 0))
  const pan = material({ color: '#b9bcc2', rough: 0.25, metal: 0.95 })
  g.add(place(group(mesh(lathe([[0, 0], [100, 0], [108, 8], [108, 130], [112, 133], [104, 133], [104, 10], [0, 8]]), pan), mesh(lathe([[108, 134], [104, 142], [40, 158], [0, 160]]), pan), mesh(ball(14), plastic('#26272b'), [0, 0, 172])), -930, -270, 0))
  return { node: g, sky: '#d9d6cc', ambient: 0.56, sun: { from: [0.7, -0.8, 1], strength: 2.3, color: '#fff6ea' } }
}

function hallway(): RoomView {
  const g = group(wallOf(rough('#c9d0c8', 0.025), [900, 900], 0, 0.8), floorOf(wood('#b98a5a', 7, 6), [1600, 1000], 0, { rough: 0.45 }), mesh(roundBox(6000, 18, 110, 4), material({ color: '#f3f1ea', rough: 0.4 }), [0, -9, 55]))
  // Door on the left, bench with shoes, picture
  const white = material({ color: '#f3f1ea', rough: 0.42 })
  g.add(mesh(roundBox(900, 40, 2080, 4), white, [-1300, -14, 1040]), mesh(roundBox(800, 50, 2010, 4), material({ color: '#e7e4da', rough: 0.45 }), [-1300, -16, 1005]))
  for (const z of [600, 1500]) g.add(mesh(roundBox(560, 56, 720, 8), white, [-1300, -17, z]))
  g.add(mesh(pill(9, 110).rotateY(H), material({ color: '#c9a44e', rough: 0.3, metal: 1 }), [-980, -75, 1020]))
  const oak = material({ surface: wood('#a9784a', 1, 9), rough: 0.55 })
  g.add(mesh(wrap(roundBox(900, 330, 40, 4), [900, 330]), oak, [640, -190, 440]))
  for (const x of [240, 1040]) g.add(mesh(wrap(roundBox(40, 300, 420, 3), [300, 700]), oak, [x, -190, 210]))
  const shoe = (c: string): Group => group(mesh(roundBox(92, 270, 24, 11), plastic('#efece4'), [0, 0, 13]), mesh(roundBox(84, 250, 50, 24), material({ color: c, rough: 0.75 }), [0, -2, 46]), mesh(roundBox(78, 130, 60, 26), material({ color: c, rough: 0.75 }), [0, 58, 74]))
  for (const [x, c] of [[430, '#33475e'], [540, '#33475e'], [760, '#8a5a35'], [870, '#8a5a35']] as const) g.add(place(shoe(c), x, -200, 0))
  g.add(place(frameOnWall(520, 680, ['#e6dccb', '#c98a4b', '#50695f']), 860, 0, 1420))
  return { node: g, sky: '#cdd1ca', ambient: 0.54, sun: { from: [-0.6, -0.95, 0.9], strength: 2.3, color: '#fff2e0' } }
}

function studio(): RoomView {
  const f = new Mesh(new CircleGeometry(6000, 64), new MeshStandardMaterial({ color: '#cbc8c2', roughness: 0.95 }))
  f.receiveShadow = true
  return { node: group(f), sky: '#d2d0ca', ambient: 0.42, sun: { from: [-0.6, -0.7, 1.1], strength: 2.4, color: '#ffffff' } }
}

export const roomView = (r: RoomName): RoomView => ({ workshop, desk, kitchen, hallway, studio })[r]()
