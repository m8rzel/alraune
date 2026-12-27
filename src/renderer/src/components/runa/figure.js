// Runa as a plush figure (three.js): body from a distance field, fur as instanced shells, moods, leaves (one per project),
// accessories (one per role). Throttles itself on slow devices. Loaded lazily by RunaFigure.tsx.
import * as T from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
const V = (x, y, z) => new T.Vector3(x, y, z),
  clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
  mix = (a, b, t) => a + (b - a) * t
const ss = (a, b, x) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const smin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}
const ell = (x, y, z, a, b, c) => {
  const k0 = Math.hypot(x / a, y / b, z / c),
    k1 = Math.hypot(x / a / a, y / b / b, z / c / c)
  return k1 < 1e-6 ? -Math.min(a, b, c) : (k0 * (k0 - 1)) / k1
}
function cone(x, y, z, A, B, ra, rb) {
  const bx = B[0] - A[0],
    by = B[1] - A[1],
    bz = B[2] - A[2],
    px = x - A[0],
    py = y - A[1],
    pz = z - A[2]
  const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz))
  return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - mix(ra, rb, t)
}
function body(x, y, z) {
  const ax = Math.abs(x)
  let d = smin(ell(x, y + 0.12, z, 1.02, 0.86, 0.92), ell(x, y - 0.62, z, 0.8, 0.72, 0.74), 0.55)
  d = smin(d, ell(x, y - 1.3, z, 0.26, 0.2, 0.26), 0.22)
  let l = cone(ax, y, z, [0.42, -0.72, 0.02], [0.5, -1.08, 0.1], 0.37, 0.25)
  l = smin(l, cone(ax, y, z, [0.5, -1.08, 0.1], [0.6, -1.2, 0.26], 0.25, 0.17), 0.16)
  d = smin(d, l, 0.24)
  d = smin(d, cone(x, y, z, [0.0, -0.75, -0.3], [-0.12, -1.15, -0.55], 0.2, 0.04), 0.2)
  d = smin(d, cone(x, y, z, [0.86, -0.42, -0.1], [1.08, -0.56, -0.12], 0.12, 0.07), 0.16)
  return d
}
function arm(x, y, z) {
  let d = cone(x, y, z, [0, 0.05, 0], [0.0, -0.4, 0.04], 0.18, 0.165)
  d = smin(d, cone(x, y, z, [0, -0.4, 0.04], [0.0, -0.54, 0.07], 0.165, 0.17), 0.08)
  d = smin(d, cone(x, y, z, [0, -0.55, 0.08], [-0.13, -0.66, 0.13], 0.08, 0.065), 0.07)
  d = smin(d, cone(x, y, z, [0.02, -0.56, 0.07], [0.03, -0.72, 0.09], 0.08, 0.065), 0.06)
  d = smin(d, cone(x, y, z, [0.03, -0.52, 0.07], [0.17, -0.62, 0.1], 0.08, 0.065), 0.06)
  return d
}
// Surface Nets
function nets(f, lo, hi, h, col) {
  const n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / h) + 1),
    [X, Y, Z] = n,
    g = new Float32Array(X * Y * Z),
    id = (i, j, k) => i + X * (j + Y * k)
  for (let k = 0; k < Z; k++) for (let j = 0; j < Y; j++) for (let i = 0; i < X; i++) g[id(i, j, k)] = f(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h)
  const vi = new Int32Array(X * Y * Z).fill(-1),
    P = [],
    I = []
  const C = []
  for (let c = 0; c < 8; c++) C.push([c & 1, (c >> 1) & 1, (c >> 2) & 1])
  const E = []
  for (let a = 0; a < 8; a++) for (const b of [1, 2, 4]) if (!(a & b)) E.push([a, a | b])
  for (let k = 0; k < Z - 1; k++)
    for (let j = 0; j < Y - 1; j++)
      for (let i = 0; i < X - 1; i++) {
        const v = C.map((c) => g[id(i + c[0], j + c[1], k + c[2])])
        let m = 0
        v.forEach((q, c) => {
          if (q < 0) m |= 1 << c
        })
        if (m === 0 || m === 255) continue
        let s = [0, 0, 0],
          q = 0
        for (const [a, b] of E) {
          if (v[a] < 0 === v[b] < 0) continue
          const t = v[a] / (v[a] - v[b])
          for (let u = 0; u < 3; u++) s[u] += mix(C[a][u], C[b][u], t)
          q++
        }
        vi[id(i, j, k)] = P.length / 3
        P.push(lo[0] + (i + s[0] / q) * h, lo[1] + (j + s[1] / q) * h, lo[2] + (k + s[2] / q) * h)
      }
  const quad = (a, b, c, d, fl) => (fl ? I.push(a, b, c, a, c, d) : I.push(a, c, b, a, d, c))
  for (let k = 1; k < Z - 1; k++)
    for (let j = 1; j < Y - 1; j++)
      for (let i = 1; i < X - 1; i++) {
        const o = g[id(i, j, k)] < 0
        if (o !== g[id(i + 1, j, k)] < 0) quad(vi[id(i, j - 1, k - 1)], vi[id(i, j, k - 1)], vi[id(i, j, k)], vi[id(i, j - 1, k)], o)
        if (o !== g[id(i, j + 1, k)] < 0) quad(vi[id(i - 1, j, k - 1)], vi[id(i - 1, j, k)], vi[id(i, j, k)], vi[id(i, j, k - 1)], o)
        if (o !== g[id(i, j, k + 1)] < 0) quad(vi[id(i - 1, j - 1, k)], vi[id(i, j - 1, k)], vi[id(i, j, k)], vi[id(i - 1, j, k)], o)
      }
  const N = [],
    K = [],
    e = 0.004,
    c = new T.Color()
  for (let a = 0; a < P.length; a += 3) {
    let [x, y, z] = [P[a], P[a + 1], P[a + 2]]
    let nx = f(x + e, y, z) - f(x - e, y, z),
      ny = f(x, y + e, z) - f(x, y - e, z),
      nz = f(x, y, z + e) - f(x, y, z - e),
      l = Math.hypot(nx, ny, nz)
    nx /= l
    ny /= l
    nz /= l
    const d = f(x, y, z)
    P[a] = x - nx * d
    P[a + 1] = y - ny * d
    P[a + 2] = z - nz * d
    N.push(nx, ny, nz)
    col(c, P[a], P[a + 1], P[a + 2], nz)
    K.push(c.r, c.g, c.b)
  }
  const G = new T.BufferGeometry()
  G.setAttribute('position', new T.Float32BufferAttribute(P, 3))
  G.setAttribute('normal', new T.Float32BufferAttribute(N, 3))
  G.setAttribute('color', new T.Float32BufferAttribute(K, 3))
  G.setIndex(I)
  return G
}
const Cc = (s) => new T.Color(s)
const cream = Cc('#fff4e6'),
  lilac = Cc('#a994ee'),
  deep = Cc('#8169d8'),
  blush = Cc('#ff8f9c'),
  tip = Cc('#f3d9bd')
let GB, GA
function geos() {
  if (GB) return
  GB = nets(body, [-1.3, -1.65, -1.1], [1.35, 1.65, 1.15], 0.042, (c, x, y, z, nz) => {
    const w = 0.07 * Math.sin(x * 5 + z * 3) + 0.05 * Math.sin(x * 11 - z * 7)
    c.copy(cream).lerp(lilac, ss(0.42, 1.12, y + w - 0.1 * z))
    c.lerp(deep, ss(1.05, 1.5, y) * 0.6)
    c.lerp(tip, ss(-0.95, -1.45, y) * 0.75)
    const q = Math.hypot((Math.abs(x) - 0.57) / 0.2, (y - 0.06) / 0.135)
    if (z > 0) c.lerp(blush, 0.75 * (1 - ss(0.35, 1.1, q)))
  })
  GA = nets(arm, [-0.3, -0.95, -0.3], [0.35, 0.35, 0.35], 0.026, (c, x, y) => {
    c.copy(cream).lerp(tip, ss(-0.45, -0.8, y) * 0.75)
  })
}
const sz = (x, y) => {
  let a = 0,
    b = 1.4
  for (let i = 0; i < 24; i++) {
    const m = (a + b) / 2
    body(x, y, m) - FL * 0.8 < 0 ? (a = m) : (b = m)
  }
  return a
}
const FL = 0.07
// Plush: many thin shells, each shows only the cross-sections of the fibres
function fur(geo, { len = FL, dens = 46, n = 24, color = null, map = null, root = 0.7, side = T.FrontSide } = {}) {
  const m = new T.MeshStandardMaterial({ vertexColors: !!geo.attributes.color, roughness: 0.95, side })
  if (color) m.color.set(color)
  m.envMapIntensity = 0.9
  m.uN = { value: n }
  m.onBeforeCompile = (q) => {
    Object.assign(q.uniforms, { uL: { value: len }, uD: { value: dens }, uN: m.uN, uR: { value: root } })
    q.vertexShader = q.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uL,uN;varying float vH;varying vec3 vB;
vec3 fh(vec3 p){p=vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));return fract(sin(p)*43758.5453)*2.-1.;}
vec3 fn(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);vec3 r=vec3(0.);for(int k=0;k<8;k++){vec3 o=vec3(k&1,(k>>1)&1,(k>>2)&1);vec3 w=mix(1.-f,f,o);r+=fh(i+o)*w.x*w.y*w.z;}return r;}`
      )
      .replace(
        '#include <begin_vertex>',
        `vH=float(gl_InstanceID)/(uN-1.);vB=position;vec3 cl=fn(position*7.)+.6*fn(position*15.);
vec3 transformed=position+normalize(normal+cl*.5*vH+vec3(0.,-.35,0.)*vH)*uL*vH*(.86+.22*cl.x);`
      )
    q.fragmentShader = q.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uD,uR;varying float vH;varying vec3 vB;
vec3 gh(vec3 p){p=fract(p*vec3(.1031,.1030,.0973));p+=dot(p,p.yxz+33.33);return fract((p.xxy+p.yxx)*p.zyx);}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{vec3 p=vB*uD,i0=floor(p);float best=9.;float id=0.;for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)for(int z=-1;z<=1;z++){vec3 c=i0+vec3(x,y,z);vec3 r=gh(c);float d=length(p-c-r);if(d<best){best=d;id=r.x;}}
 float tall=.62+.38*id;if(vH>.02&&best>.62*(1.-.72*vH/tall)) discard;if(vH>tall) discard;
 diffuseColor.rgb*=mix(uR,1.1,pow(vH,.75))*(.93+.14*id);}`
      )
  }
  m.customProgramCacheKey = () => 'fur'
  const x = new T.InstancedMesh(geo, m, n)
  const I = new T.Matrix4()
  for (let k = 0; k < n; k++) x.setMatrixAt(k, I)
  x.frustumCulled = false
  x.receiveShadow = true
  const g = new T.Group()
  g.add(x)
  const c = new T.Mesh(geo, new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false }))
  c.castShadow = true
  g.add(c)
  g.furMat = m
  x.shells = (k) => {
    x.count = m.uN.value = Math.max(6, Math.round(n * k))
  }
  return g
}
const phys = (o) => new T.MeshPhysicalMaterial({ roughness: 0.5, ...o })
function leafGeo(L = 1.5, W = 0.43) {
  const U = 26,
    H = 12,
    P = [],
    K = [],
    I = [],
    a = Cc('#2f9e5b'),
    b = Cc('#8ddc6a'),
    c = new T.Color()
  for (const s of [1, -1])
    for (let u = 0; u <= U; u++)
      for (let v = 0; v <= H; v++) {
        const t = u / U,
          q = (v / H) * 2 - 1
        const w = W * (0.16 * (1 - t) + Math.pow(Math.sin(Math.PI * Math.pow(t, 0.72)), 0.8)) * (1 - 0.0 * t)
        const ang = 1.15 * t * t,
          y = L * (t - 0.2 * t * t * t),
          z = L * 0.4 * t * t * t + 0 * ang
        const cup = 0.32 * w * q * q - 0.05 * w * Math.exp(-q * q * 40)
        const th = 0.075 * Math.sqrt(1 - q * q) * (1 - Math.pow(t, 6)) + (t < 0.12 ? 0.03 * (1 - t / 0.12) * (1 - q * q) : 0)
        P.push(w * q, y - cup * 0.5, z + cup + s * th * -1)
        c.copy(a).lerp(b, clamp(t * 0.75 + 0.18 * Math.abs(q)))
        if (Math.abs(q) < 0.1 && t < 0.9) c.lerp(Cc('#1f7a45'), 0.6)
        K.push(c.r, c.g, c.b)
      }
  const o = (U + 1) * (H + 1)
  for (let s = 0; s < 2; s++)
    for (let u = 0; u < U; u++)
      for (let v = 0; v < H; v++) {
        const p = s * o + u * (H + 1) + v,
          q = p + H + 1
        s ? I.push(p, p + 1, q, q, p + 1, q + 1) : I.push(p, q, p + 1, q, q + 1, p + 1)
      }
  const G = new T.BufferGeometry()
  G.setAttribute('position', new T.Float32BufferAttribute(P, 3))
  G.setAttribute('color', new T.Float32BufferAttribute(K, 3))
  G.setIndex(I)
  G.computeVertexNormals()
  return G
}
function tube(pts, r, m, seg = 32) {
  const c = new T.CatmullRomCurve3(pts)
  const g = new T.Group()
  g.add(new T.Mesh(new T.TubeGeometry(c, seg, r, 12), m))
  for (const p of [pts[0], pts[pts.length - 1]]) {
    const s = new T.Mesh(new T.SphereGeometry(r, 12, 10), m)
    s.position.copy(p)
    g.add(s)
  }
  return g
}
const on = (x, y, o = 0.0) => V(x, y, sz(x, y) + o)
export const MOODS = {
  idle: { la: [0.1, 0, 0.42], ra: [0.1, 0, 0.42], mouth: 'smile', brow: 0 },
  beat: { la: [0.1, 0, 0.5], ra: [-1.0, -0.75, 0.25], mouth: 'smile', brow: 0.03, lid: 0.0, hot: 1 },
  sleep: { la: [0.1, 0, 0.3], ra: [0.1, 0, 0.3], mouth: 'tiny', brow: 0, lid: 1, pot: 1, droop: 0.3 },
  work: { la: [-0.75, -0.75, 0.12], ra: [-0.75, -0.75, 0.12], mouth: 'flat', brow: -0.02, look: [0, -0.5], laptop: 1 },
  think: { la: [0.1, 0, 0.4], ra: [-2.05, -0.75, 0.05], mouth: 'side', brow: 0.06, look: [0.6, 0.7], tilt: 0.1 },
  challenge: { la: [-0.75, -0.7, 0.2], ra: [-0.35, 0.1, 2.35], mouth: 'skew', brow: 0.05, browAsym: 1, lid: 0.22, tilt: -0.07, hips: 1 },
  need: { la: [0.1, 0, 0.4], ra: [0.1, 0.2, 2.65], mouth: 'open', brow: 0.09, hop: 0.08, wave: 1 },
  happy: { la: [-0.1, 0.1, 2.5], ra: [-0.1, 0.1, 2.5], mouth: 'open', brow: 0.09, happyEyes: 1, hop: 0.13 }
}
export function create(cv, o = {}) {
  geos()
  o = { mood: 'idle', leaves: ['work', 'work', 'wait', 'calm'], acc: null, yaw: -0.18, zoom: 1, cy: 0.38, follow: true, ...o }
  const R = new T.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, preserveDrawingBuffer: !!o.still })
  R.setClearColor(0, 0)
  R.toneMapping = T.NeutralToneMapping
  R.toneMappingExposure = 1.02
  R.shadowMap.enabled = true
  R.shadowMap.type = T.PCFShadowMap
  const S = new T.Scene(),
    cam = new T.PerspectiveCamera(24, 1, 0.1, 60)
  const pm = new T.PMREMGenerator(R)
  S.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture
  S.environmentIntensity = 0.55
  const key = new T.DirectionalLight('#fff3e2', 2.1)
  key.position.set(-3, 5.5, 5)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  Object.assign(key.shadow.camera, { left: -3, right: 3, top: 3.5, bottom: -3 })
  key.shadow.radius = 6
  key.shadow.bias = -0.0006
  key.shadow.normalBias = 0.03
  S.add(key)
  const rim = new T.DirectionalLight('#9fb0ff', 2.2)
  rim.position.set(4, 3, -4)
  S.add(rim)
  S.add(new T.HemisphereLight('#ffffff', '#d9c8ff', 0.6))
  const root = new T.Group()
  S.add(root)
  const B = new T.Group()
  root.add(B)
  const skin = phys({ vertexColors: true, roughness: 0.52, sheen: 0.6, sheenRoughness: 0.5, sheenColor: Cc('#ffd9ea'), clearcoat: 0.12, clearcoatRoughness: 0.5 })
  const add = (g, m, p = B) => {
    const x = new T.Mesh(g, m)
    x.castShadow = x.receiveShadow = true
    p.add(x)
    return x
  }
  B.add(fur(GB, {}))
  // Fabric label on the side
  {
    const g = new T.Group()
    g.position.set(0.8, -0.7, 0.5)
    g.rotation.set(0, 0.55, -0.12)
    B.add(g)
    const t = add(new T.BoxGeometry(0.24, 0.17, 0.018), phys({ color: '#3e63ff', roughness: 0.9 }), g)
    t.position.x = 0.07
    const w = phys({ color: '#ffffff', roughness: 0.9 })
    ;[-1, 1].forEach((q) => {
      const o = new T.Mesh(new T.TorusGeometry(0.033, 0.0095, 8, 24), w)
      o.position.set(0.1 + q * 0.024, 0, 0.012)
      g.add(o)
    })
  }
  // Face
  const face = new T.Group()
  B.add(face)
  const blk = phys({ color: '#1c1626', roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05 }),
    wht = new T.MeshBasicMaterial({ color: '#ffffff' }),
    ink = phys({ color: '#3a2745', roughness: 0.95 })
  const eyes = [-1, 1].map((s) => {
    const g = new T.Group(),
      p = on(s * 0.33, 0.36, -0.022)
    g.position.copy(p)
    g.rotation.y = s * 0.3
    g.rotation.x = -0.06
    const open = new T.Group()
    g.add(open)
    const e = new T.Mesh(new T.SphereGeometry(1, 36, 28), blk)
    e.scale.set(0.157, 0.2, 0.09)
    open.add(e)
    const h = new T.Mesh(new T.SphereGeometry(0.047, 16, 12), wht)
    h.position.set(-0.05, 0.078, 0.078)
    h.scale.z = 0.35
    open.add(h)
    const h2 = new T.Mesh(new T.SphereGeometry(0.022, 12, 10), wht)
    h2.position.set(0.055, -0.07, 0.08)
    h2.scale.z = 0.35
    open.add(h2)
    const arc = (d) => {
      const p = []
      for (let i = 0; i <= 10; i++) {
        const t = (i / 10) * 2 - 1
        p.push(V(t * 0.14, d * (0.075 * (1 - t * t) - 0.03), 0.075 - 0.035 * t * t))
      }
      return tube(p, 0.03, ink, 20)
    }
    const shut = arc(-1),
      joy = arc(1)
    shut.visible = joy.visible = false
    g.add(shut, joy)
    face.add(g)
    const bp = []
    for (let i = 0; i <= 6; i++) {
      const t = (i / 6) * 2 - 1
      bp.push(V(t * 0.095, 0.022 * (1 - t * t), -0.03 * t * t * 1))
    }
    const br = tube(bp, 0.03, phys({ color: '#5f48b0', roughness: 0.95 }), 12)
    br.position.copy(on(s * 0.35, 0.69, 0.02))
    br.rotation.x = -0.45
    br.rotation.y = s * 0.4
    face.add(br)
    return { g, open, shut, joy, br, by: br.position.y, s }
  })
  const mouths = {}
  const mk = (n, f, r = 0.027) => {
    const p = []
    for (let i = 0; i <= 12; i++) {
      const [x, y] = f((i / 12) * 2 - 1)
      p.push(on(x, y, 0.004))
    }
    face.add((mouths[n] = tube(p, r, ink)))
  }
  mk('smile', (t) => [t * 0.11, 0.12 + 0.05 * t * t])
  mk('tiny', (t) => [t * 0.045, 0.13 + 0.015 * t * t])
  mk('flat', (t) => [t * 0.06, 0.13])
  mk('side', (t) => [0.05 + t * 0.07, 0.12 + 0.03 * t])
  mk('skew', (t) => [t * 0.1, 0.12 + 0.028 * t - 0.012 * t * t])
  {
    const s = new T.Shape()
    s.moveTo(-0.125, 0.05)
    s.quadraticCurveTo(0, 0.02, 0.125, 0.05)
    s.bezierCurveTo(0.12, -0.13, -0.12, -0.13, -0.125, 0.05)
    const g = new T.Group(),
      m = new T.Mesh(
        new T.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, curveSegments: 20 }),
        phys({ color: '#4a1f3d', roughness: 0.5 })
      )
    g.add(m)
    const t = new T.Mesh(new T.SphereGeometry(1, 20, 14), phys({ color: '#ff7f92', roughness: 0.5 }))
    t.scale.set(0.062, 0.036, 0.022)
    t.position.set(0, -0.05, 0.03)
    g.add(t)
    g.position.copy(on(0, 0.12, -0.012))
    g.rotation.x = -0.0
    face.add(g)
    mouths.open = g
  }
  // Arms
  const arms = [-1, 1].map((s) => {
    const g = new T.Group()
    g.position.set(s * 0.86, 0.02, 0.2)
    const m = new T.Group()
    m.scale.x = s
    g.add(m)
    const i = new T.Group()
    m.add(i)
    {
      const a = fur(GA, { dens: 48, n: 20, len: 0.062 })
      a.scale.setScalar(1.05)
      i.add(a)
    }
    B.add(g)
    return { g, i, s }
  })
  // Leaves
  const lg = leafGeo(),
    crown = new T.Group()
  crown.position.set(0, 1.42, 0)
  B.add(crown)
  let leaves = []
  function setLeaves(st) {
    leaves.forEach((l) => crown.remove(l.p))
    const n = st.length
    leaves = st.map((k, i) => {
      const p = new T.Group()
      const f = n === 1 ? 0 : (i / (n - 1)) * 2 - 1
      p.rotation.y = n === 1 ? 2.6 : 0.85 + ((Math.PI * 2 - 1.7) * i) / (n - 1)
      const q = new T.Group()
      p.add(q)
      const m = phys({ vertexColors: true, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35, side: T.DoubleSide, sheen: 0.3, sheenColor: Cc('#eaffc0') })
      const x = fur(lg, { len: 0.035, dens: 46, n: 12, root: 0.62 })
      q.add(x)
      const m2 = x.furMat
      x.scale.setScalar(0.92 + 0.14 * Math.cos(i * 2.4) + (Math.abs(f) < 0.5 ? 0.12 : 0))
      crown.add(p)
      return { p, q, m: m2, k, f, d: 0 }
    })
  }
  setLeaves(o.leaves)
  // Flower = heartbeat
  const fl = new T.Group()
  fl.position.set(0.1, 0.1, 0.36)
  fl.rotation.set(1.0, 0, -0.2)
  crown.add(fl)
  const pg = new T.SphereGeometry(1, 28, 20)
  pg.scale(0.13, 0.06, 0.17)
  const pets = []
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2,
      m = fur(pg, { color: '#4d70ff', len: 0.03, dens: 50, n: 10, root: 0.6 })
    m.furMat.emissive.set('#3e63ff')
    pets.push(m.furMat)
    fl.add(m)
    m.position.set(Math.sin(a) * 0.15, 0.02, Math.cos(a) * 0.15)
    m.rotation.order = 'YXZ'
    m.rotation.y = a
    m.rotation.x = -0.35
  }
  const cg = new T.SphereGeometry(0.085, 24, 18),
    cen = fur(cg, { color: '#ffcf5a', len: 0.025, dens: 55, n: 9, root: 0.65 })
  fl.add(cen)
  cen.position.y = 0.06
  // Accessories
  const acc = new T.Group()
  B.add(acc)
  function setAcc(k) {
    while (acc.children.length) acc.remove(acc.children[0])
    if (!k) return
    if (k === 'brille') {
      const m = phys({ color: '#1f1a2b', roughness: 0.25, clearcoat: 1 })
      ;[-1, 1].forEach((s) => {
        const t = add(new T.TorusGeometry(0.235, 0.026, 14, 48), m, acc)
        t.position.copy(on(s * 0.33, 0.36, 0.055))
        t.rotation.y = s * 0.26
        t.rotation.x = -0.05
        const gl = new T.Mesh(new T.CircleGeometry(0.225, 40), new T.MeshPhysicalMaterial({ color: '#dfe7ff', transparent: true, opacity: 0.16, roughness: 0.05 }))
        gl.position.copy(t.position)
        gl.rotation.copy(t.rotation)
        acc.add(gl)
        acc.add(tube([on(s * 0.56, 0.38, 0.02), V(s * 0.8, 0.4, 0.35), V(s * 0.84, 0.4, 0.0)], 0.02, m))
      })
      acc.add(tube([on(-0.1, 0.39, 0.09), on(0, 0.42, 0.1), on(0.1, 0.39, 0.09)], 0.022, m))
    }
    if (k === 'krawatte') {
      const m = phys({ color: '#3e63ff', roughness: 0.45, sheen: 0.8 })
      const y = -0.2
      const kn = add(new T.SphereGeometry(1, 24, 18), m, acc)
      kn.scale.set(0.095, 0.08, 0.06)
      kn.position.copy(on(0, y, 0.03))
      const s = new T.Shape()
      s.moveTo(-0.06, 0)
      s.lineTo(0.06, 0)
      s.lineTo(0.15, -0.42)
      s.lineTo(0, -0.56)
      s.lineTo(-0.15, -0.42)
      s.closePath()
      const t = add(new T.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 4 }), m, acc)
      t.position.copy(on(0, y - 0.05, 0.0))
      t.rotation.x = 0.12
      const w = phys({ color: '#ffffff', roughness: 0.6 })
      ;[-1, 1].forEach((q) => {
        const c = add(new T.SphereGeometry(1, 20, 14), w, acc)
        c.scale.set(0.15, 0.055, 0.035)
        c.position.copy(on(q * 0.16, y + 0.05, 0.015))
        c.rotation.z = q * 0.45
        c.rotation.y = q * 0.2
      })
    }
    if (k === 'barett') {
      const m = phys({ color: '#ff7a45', roughness: 0.85, sheen: 1, sheenColor: Cc('#ffd0b0') })
      const g = new T.Group()
      g.position.set(-0.47, 1.08, 0.2)
      g.rotation.set(0.12, 0, 0.62)
      acc.add(g)
      const c = add(new T.SphereGeometry(1, 48, 32), m, g)
      c.scale.set(0.52, 0.2, 0.5)
      c.position.y = 0.1
      const b = add(new T.TorusGeometry(0.33, 0.055, 14, 48), phys({ color: '#d95a28', roughness: 0.9 }), g)
      b.rotation.x = Math.PI / 2
      b.position.y = -0.03
      const z = add(new T.CapsuleGeometry(0.028, 0.08, 6, 12), m, g)
      z.position.y = 0.33
      z.rotation.z = 0.3
    }
    if (k === 'headset') {
      const m = phys({ color: '#26262b', roughness: 0.35, clearcoat: 0.6 })
      const p = []
      for (let i = 0; i <= 20; i++) {
        const a = ((i / 20) * 2 - 1) * 1.62
        p.push(V(Math.sin(a) * 1.0, 0.4 + Math.cos(a) * 0.93, 0.12))
      }
      acc.add(tube(p, 0.04, m, 60))
      ;[-1, 1].forEach((s) => {
        const c = add(new T.CylinderGeometry(0.2, 0.2, 0.13, 32), m, acc)
        c.rotation.z = Math.PI / 2
        c.position.set(s * 0.97, 0.38, 0.14)
        const q = add(new T.CylinderGeometry(0.13, 0.13, 0.15, 28), phys({ color: '#12c795', roughness: 0.5 }), acc)
        q.rotation.z = Math.PI / 2
        q.position.set(s * 0.985, 0.38, 0.14)
      })
      acc.add(tube([V(-0.98, 0.26, 0.16), V(-0.86, 0.04, 0.58), on(-0.28, 0.0, 0.13)], 0.022, m))
      const mc = add(new T.SphereGeometry(0.052, 16, 12), m, acc)
      mc.position.copy(on(-0.26, 0.0, 0.13))
    }
  }
  setAcc(o.acc)
  // Pot and laptop
  const pot = new T.Group()
  root.add(pot)
  pot.position.y = -0.36
  {
    const pr = [
      [0.0, -1.75],
      [0.82, -1.75],
      [0.9, -1.7],
      [1.2, -0.35],
      [1.22, -0.3],
      [1.34, -0.3],
      [1.38, -0.25],
      [1.38, 0.02],
      [1.34, 0.07],
      [1.2, 0.07],
      [1.17, 0.02],
      [1.15, -0.12]
    ].map((a) => new T.Vector2(...a))
    {
      const c = new T.CatmullRomCurve3(
        pr.map((v) => new T.Vector3(v.x, v.y, 0)),
        false,
        'catmullrom',
        0.25
      )
      pot.add(
        fur(
          new T.LatheGeometry(
            c.getPoints(70).map((v) => new T.Vector2(Math.max(0, v.x), v.y)),
            96
          ),
          { color: '#4a6dff', len: 0.04, dens: 52, n: 12, root: 0.62 }
        )
      )
    }
    const so = add(new T.SphereGeometry(1, 48, 20, 0, Math.PI * 2, 0, Math.PI / 2), phys({ color: '#4b3428', roughness: 1 }), pot)
    so.scale.set(1.16, 0.16, 1.16)
    so.position.y = -0.1
    for (let i = 0; i < 34; i++) {
      const a = i * 2.4,
        r = 0.78 + 0.32 * (((i * 37) % 17) / 17),
        q = add(new T.IcosahedronGeometry(0.04 + 0.035 * (((i * 13) % 7) / 7), 1), phys({ color: i % 3 ? '#5c4132' : '#3c291f', roughness: 1 }), pot)
      q.position.set(Math.sin(a) * r, 0.0 + 0.05 * (1 - r), Math.cos(a) * r)
    }
  }
  const lap = new T.Group()
  root.add(lap)
  {
    const m = phys({ color: '#d9dbe4', roughness: 0.35, metalness: 0.5 })
    const b = add(new T.BoxGeometry(1.15, 0.045, 0.7), m, lap)
    const l = add(new T.BoxGeometry(1.15, 0.75, 0.045), m, lap)
    l.position.set(0, 0.35, 0.42)
    l.rotation.x = 0.28
    const k = document.createElement('canvas')
    k.width = k.height = 8
    lap.position.set(0, -0.93, 1.12)
    lap.rotation.x = 0.05
    const kn = [-1, 1].map((q) => {
      const d = new T.Mesh(new T.TorusGeometry(0.06, 0.016, 10, 28), phys({ color: '#3e63ff', roughness: 0.4 }))
      d.position.set(q * 0.045, 0.36, 0.45)
      d.rotation.x = 0.28
      lap.add(d)
    })
  }
  // Shadow
  const sh = document.createElement('canvas')
  sh.width = sh.height = 128
  const x2 = sh.getContext('2d'),
    gr = x2.createRadialGradient(64, 64, 4, 64, 64, 62)
  gr.addColorStop(0, 'rgba(42,30,86,.42)')
  gr.addColorStop(0.45, 'rgba(42,30,86,.17)')
  gr.addColorStop(1, 'rgba(42,30,86,0)')
  x2.fillStyle = gr
  x2.fillRect(0, 0, 128, 128)
  const shd = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sh), transparent: true, depthWrite: false }))
  shd.rotation.x = -Math.PI / 2
  shd.position.y = -1.52
  S.add(shd)
  // Animation
  const cur = { la: [...MOODS.idle.la], ra: [...MOODS.idle.ra], lid: 0, brow: 0, asym: 0, tilt: 0, pot: 0, lx: 0, ly: 0, hot: 0, hop: 0, droop: 0 }
  let mood = o.mood,
    look = [0, 0],
    hi = -1,
    t = 0,
    last = 0,
    raf = 0,
    first = true
  // Levels for slow devices: resolution, share of the fur shells, minimum gap between frames in ms (30 = every second frame)
  const LV = [
    [1.5, 1, 30],
    [1, 0.7, 30],
    [0.8, 0.45, 30],
    [0.6, 0.3, 50],
    [0.6, 0.3, 800, 1]
  ]
  let q = 0
  const shells = () => S.traverse((x) => x.shells && x.shells(LV[q][1]))
  function size() {
    const w = cv.clientWidth || cv.width,
      h = cv.clientHeight || cv.height,
      d = o.still ? 1 : Math.min(LV[q][0], (window.devicePixelRatio || 1) * Math.min(1, LV[q][0]))
    if (cv._w !== w || cv._h !== h || cv._d !== d) {
      cv._w = w
      cv._h = h
      cv._d = d
      R.setPixelRatio(d)
      R.setSize(w, h, false)
      cam.aspect = w / h
      cam.updateProjectionMatrix()
    }
  }
  const LC = { work: [1, 1, 1], calm: [0.62, 0.78, 0.68], wait: [4.2, 0.92, 0.25], done: [1.05, 1.2, 1] }
  function frame(dt) {
    t += dt
    size()
    const m = MOODS[mood],
      k = first ? 1 : 1 - Math.exp(-dt * 7)
    first = false
    const go = (n, v) => (cur[n] = mix(cur[n], v, k))
    for (let i = 0; i < 3; i++) {
      cur.la[i] = mix(cur.la[i], m.la[i], k)
      cur.ra[i] = mix(cur.ra[i], m.ra[i], k)
    }
    go('lid', m.lid || 0)
    go('brow', m.brow || 0)
    go('asym', m.browAsym || 0)
    go('tilt', m.tilt || 0)
    go('pot', m.pot || 0)
    go('hot', m.hot || 0)
    go('hop', m.hop || 0)
    go('droop', m.droop || 0)
    const L = m.look || (o.follow ? look : [0, 0])
    go('lx', L[0])
    go('ly', L[1])
    const br = Math.sin(t * 1.9),
      hop = cur.hop * Math.abs(Math.sin(t * 3.4))
    B.scale.set(1 + 0.012 * br - hop * 0.05, 1 - 0.012 * br + hop * 0.08, 1 + 0.012 * br)
    B.position.y = hop + 0
    B.rotation.set(-cur.ly * 0.1, o.yaw + cur.lx * 0.3, cur.tilt + 0.012 * Math.sin(t * 0.9))
    pot.visible = cur.pot > 0.02
    pot.scale.setScalar(Math.max(0.001, ss(0, 1, cur.pot)))
    lap.visible = !!m.laptop
    lap.position.y = -0.93 + 0 * br
    {
      const q = mix(1, 0.84, cur.pot)
      root.scale.setScalar(q)
      root.position.y = mix(0, 0.28, cur.pot)
    }
    arms.forEach((a) => (a.g.visible = cur.pot < 0.5))
    if (m.laptop) lap.rotation.y = o.yaw
    if (m.laptop) lap.position.set(Math.sin(o.yaw) * 1.35, -1.02, Math.cos(o.yaw) * 1.35)
    lap.scale.setScalar(0.92)
    const wv = m.wave ? 0.28 * Math.sin(t * 9) : 0
    arms.forEach((a, i) => {
      const r = i ? cur.ra : cur.la,
        j = m.laptop ? 0.09 * Math.sin(t * 14 + i * 2) : 0
      a.i.rotation.set(r[0] + j, r[1], r[2] + 0.03 * br + (i ? wv : 0))
      a.g.position.y = 0.02 + (Math.abs(r[2]) > 1.6 ? 0.16 : 0)
    })
    const ph = t % 4.3,
      bl = ph < 0.16 ? Math.sin((ph / 0.16) * Math.PI) : 0
    eyes.forEach((e) => {
      const shut = cur.lid > 0.8,
        joy = !!m.happyEyes
      e.open.visible = !shut && !joy
      e.shut.visible = shut
      e.joy.visible = joy && !shut
      e.open.scale.y = Math.max(0.06, (1 - bl) * (1 - cur.lid * 0.95))
      e.open.position.set(cur.lx * 0.035, cur.ly * 0.03, 0)
      e.br.position.y = e.by + cur.brow + cur.asym * (e.s > 0 ? 0.09 : -0.07)
      e.br.rotation.z = cur.asym * (e.s > 0 ? 0.12 : 0.26) * 1
      e.br.visible = !shut
    })
    for (const n in mouths) mouths[n].visible = n === m.mouth
    const bp = t % 1.6,
      p = (Math.exp(-Math.pow((bp - 0.12) / 0.07, 2)) + 0.7 * Math.exp(-Math.pow((bp - 0.36) / 0.09, 2))) * (mood === 'sleep' ? 0.35 : 0.55 + 0.6 * cur.hot)
    fl.scale.setScalar(1 + 0.17 * p)
    pets.forEach((q) => (q.emissiveIntensity = 0.04 + 0.8 * p))
    leaves.forEach((l, i) => {
      const w = l.k === 'wait' ? 0.55 : l.k === 'calm' ? 0.18 : 0,
        h = i === hi
      l.d = mix(l.d, w + cur.droop - (h ? 0.25 : 0), k)
      l.q.rotation.x = 0.36 + 0.12 * Math.abs(l.f) + l.d + 0.035 * Math.sin(t * (l.k === 'work' ? 2.6 : 1.3) + i * 1.7)
      l.q.rotation.z = 0.03 * Math.sin(t * 1.1 + i)
      const c = LC[l.k] || LC.work
      l.m.color.setRGB(...c)
      l.m.emissive.set(h ? '#4c8a2a' : '#000000')
      l.m.emissiveIntensity = h ? 0.55 : 0
    })
    shd.scale.setScalar(mix(3.5 - hop * 1.6, 3.6, cur.pot))
    shd.position.y = mix(-1.33, -1.5, cur.pot)
    const D = (11.2 / o.zoom) * (cam.aspect < 0.82 ? 0.82 / cam.aspect : 1)
    cam.position.set(0, o.cy + 1.0, D)
    cam.lookAt(0, o.cy, 0)
    R.render(S, cam)
  }
  const api = {
    frame,
    setMood(m) {
      mood = m in MOODS ? m : 'idle'
    },
    setAcc,
    setLeaves(v) {
      setLeaves(v)
      shells()
    },
    highlight(i) {
      hi = i
    },
    look(x, y) {
      look = [clamp(x, -1, 1), clamp(y, -1, 1)]
    },
    still(sec = 0.75) {
      t = sec - 0.001
      frame(0.001)
      return cv.toDataURL('image/png')
    },
    start() {
      const rm = matchMedia('(prefers-reduced-motion: reduce)')
      let vis = true
      const io = new IntersectionObserver((e) => {
        vis = e[0].isIntersecting
      })
      io.observe(cv)
      const mv = (e) => {
        const r = cv.getBoundingClientRect()
        if (!r.width) return
        api.look((e.clientX - r.left - r.width / 2) / (r.width * 0.7), -(e.clientY - r.top - r.height * 0.45) / (r.height * 0.6))
      }
      window.addEventListener('pointermove', mv)
      let seen = 0,
        sum = 0
      const tick = (n) => {
        raf = requestAnimationFrame(tick)
        if (!vis || document.hidden) {
          last = n
          seen = sum = 0
          return
        }
        const gap = n - last
        if (gap < Math.max(14, rm.matches ? 250 : LV[q][2])) return
        last = n
        if (!rm.matches && !LV[q][3] && ++seen > 4) {
          sum += gap
          if (seen >= 12 || sum > 1200) {
            if (sum / (seen - 4) > (q === 3 ? 180 : 46)) {
              q++
              shells()
            }
            seen = sum = 0
          }
        }
        if (rm.matches) {
          t = 0.75
          first = true
          frame(0)
        } else frame(Math.min(0.05, gap / 1000 || 0))
      }
      raf = requestAnimationFrame(tick)
      api.stop = () => {
        cancelAnimationFrame(raf)
        window.removeEventListener('pointermove', mv)
        io.disconnect()
        R.dispose()
        R.forceContextLoss && R.forceContextLoss()
      }
      return api
    }
  }
  return api
}
