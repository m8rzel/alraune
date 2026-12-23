// Files of a shared page in the frame (frame.html) – so that it runs in the link as in the app's preview.
// In the app every page lives in its version folder (leitstand-artifact://…/boards/start.html) and loads files lying
// next to it: its own modules, stylesheets, images, fonts, textures, 3D models, JSON. In the link this folder
// does not exist (the frame has an opaque origin and the address /l/assets/frame.html). Therefore the
// link brings the files along (LinkFile, base64), and the frame
//  1. creates a blob: address for each file (stylesheets and modules rewritten beforehand: their relative references
//     point to the blob: addresses of the neighboring files, import.meta.url to the file's virtual address),
//  2. rewrites the page's HTML (src, href, poster, srcset, style, <style>, inline modules, import maps),
//  3. inserts a small mediator as the first script that redirects relative addresses to the files at runtime:
//     fetch, XMLHttpRequest, src/href of images, media, scripts and stylesheets, setAttribute, Audio, Worker,
//     FontFace. Libraries such as three.js (TextureLoader, GLTFLoader, FileLoader) work through it unchanged.
// Virtual address of the page: https://alraune-link.invalid/<path in the version folder>. It is never loaded.
// Pure functions except for preparePage (needs DOMParser, Blob, URL.createObjectURL); tested in
// server/test/frame-vfs.test.ts and with Chromium in tests/link-files-e2e.test.ts.

export const VFS_BASE = 'https://alraune-link.invalid/'

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i

/** Path in the version folder for a virtual address (without query and fragment), otherwise null */
export function vfsPath(url) {
  if (typeof url !== 'string' || !url.startsWith(VFS_BASE)) return null
  let p = url.slice(VFS_BASE.length).split(/[?#]/)[0]
  try {
    p = decodeURIComponent(p)
  } catch {
    return null
  }
  return p
}

/** Relative address ref (from the file with the virtual address from) to a virtual address; foreign ones stay null */
export function resolveVirtual(ref, from) {
  if (typeof ref !== 'string') return null
  const r = ref.trim()
  if (r === '' || r.startsWith('#')) return null
  if (ABSOLUTE.test(r) || r.startsWith('//')) return r.startsWith(VFS_BASE) ? r : null
  try {
    return new URL(r, from).href
  } catch {
    return null
  }
}

/** Is a module specifier relative (./, ../, /)? Bare names ("three") are resolved by the import map. */
const isRelativeSpecifier = (s) => s.startsWith('./') || s.startsWith('../') || s.startsWith('/')

const MODULE_EXT = /\.(m?js|cjs)$/i
const CSS_EXT = /\.css$/i

/**
 * Rewrite relative module specifiers in JavaScript: import … from '…', export … from '…', import '…', import('…').
 * map(spec) returns the new address or null (unchanged). Plus import.meta.url → virtual address of the file (selfUrl).
 */
export function rewriteModule(code, selfUrl, map) {
  const swap = (quote, spec) => {
    if (!isRelativeSpecifier(spec) && !spec.startsWith(VFS_BASE)) return null
    const to = map(spec)
    return to ? `${quote}${to}${quote}` : null
  }
  let out = code
    // static: from '…' (import and export) and bare import '…'
    .replace(/(\bfrom\s*|\bimport\s*)(["'])([^"'\n]+)\2/g, (m, pre, q, spec) => {
      const r = swap(q, spec)
      return r ? pre + r : m
    })
    // dynamic: import('…') or import("…") with fixed text
    .replace(/(\bimport\s*\(\s*)(["'`])([^"'`\n$]+)\2(\s*[,)])/g, (m, pre, q, spec, post) => {
      const r = swap(q, spec)
      return r ? pre + r + post : m
    })
  if (selfUrl) out = out.replace(/\bimport\.meta\.url\b/g, JSON.stringify(selfUrl))
  return out
}

/** Redirect url(…) and @import in CSS to new addresses (map as above, but every non-absolute address is relative) */
export function rewriteCss(css, map) {
  return css
    .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (m, q, ref) => {
      const to = map(ref)
      return to ? `url("${to}")` : m
    })
    .replace(/@import\s+(["'])([^"']+)\1/gi, (m, q, ref) => {
      const to = map(ref)
      return to ? `@import "${to}"` : m
    })
}

/** srcset: each address separately, width or density descriptor stays */
export function rewriteSrcset(v, map) {
  return v
    .split(',')
    .map((part) => {
      const m = /^(\s*)(\S+)(.*)$/.exec(part)
      if (!m) return part
      const to = map(m[2])
      return to ? `${m[1]}${to}${m[3]}` : part
    })
    .join(',')
}

function base64Bytes(d) {
  const bin = atob(d)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function utf8(d) {
  return new TextDecoder().decode(base64Bytes(d))
}

/**
 * File system from the link's files: path → blob: address, created on demand. Stylesheets and modules are
 * rewritten beforehand; cycles between modules (a imports b imports a) stay unresolved.
 */
export function createVfs(files, env = globalThis) {
  const urls = new Map()
  const busy = new Set()
  const has = (p) => Object.prototype.hasOwnProperty.call(files, p)
  const blobOf = (p) => {
    if (urls.has(p)) return urls.get(p)
    if (!has(p) || busy.has(p)) return null
    const f = files[p]
    const self = VFS_BASE + p.split('/').map(encodeURIComponent).join('/')
    busy.add(p)
    let blob
    try {
      if (MODULE_EXT.test(p) || /javascript/i.test(f.t)) {
        const code = rewriteModule(utf8(f.d), self, (spec) => urlFor(resolveVirtual(spec, self)))
        blob = new env.Blob([code], { type: 'text/javascript' })
      } else if (CSS_EXT.test(p) || /^text\/css/i.test(f.t)) {
        blob = new env.Blob([rewriteCss(utf8(f.d), (ref) => urlFor(resolveVirtual(ref, self)))], { type: 'text/css' })
      } else if (f.b) blob = f.b // already a Blob (board-frame.js frameFiles)
      else blob = new env.Blob([base64Bytes(f.d)], { type: f.t || 'application/octet-stream' })
    } finally {
      busy.delete(p)
    }
    const u = env.URL.createObjectURL(blob)
    urls.set(p, u)
    return u
  }
  /** virtual address → blob: address (fragment stays) or null */
  const urlFor = (virtual) => {
    const p = vfsPath(virtual)
    if (p === null) return null
    const u = blobOf(p)
    if (!u) return null
    const hash = virtual.indexOf('#')
    return hash >= 0 ? u + virtual.slice(hash) : u
  }
  return { urlFor, blobOf, files }
}

/** Attributes with addresses per element (a-href stays: the web view does not handle navigation to other boards) */
const URL_ATTRS = [
  ['img', ['src']],
  ['source', ['src']],
  ['video', ['src', 'poster']],
  ['audio', ['src']],
  ['track', ['src']],
  ['script', ['src']],
  ['link', ['href']],
  ['image', ['href', 'xlink:href']],
  ['use', ['href', 'xlink:href']],
  ['feImage', ['href', 'xlink:href']],
  ['object', ['data']],
  ['embed', ['src']],
  ['input', ['src']],
  ['iframe', ['src']],
]

/**
 * Runtime mediator (as text, runs as the page's first script): redirects relative addresses to the files. map is the
 * finished table path → blob: address (all files created in advance), docUrl the page's virtual address.
 */
export function shimSource(map, docUrl) {
  return `(function(){
var B=${JSON.stringify(VFS_BASE)},D=${JSON.stringify(docUrl)},M=${JSON.stringify(map)};
var here=location.href.replace(/[^/]*([?#].*)?$/,'');
function to(u){
  if(u==null)return u;
  var s=(typeof u==='string')?u:(u instanceof URL?u.href:null);
  if(s===null)return u;
  var t=s.trim();
  if(t===''||t.charAt(0)==='#'||/^(blob|data|about|javascript):/i.test(t))return u;
  var abs;
  if(t.indexOf(here)===0)abs=new URL(t.slice(here.length),D).href;
  else if(/^[a-z][a-z0-9+.-]*:/i.test(t)||t.indexOf('//')===0){if(t.indexOf(B)!==0)return u;abs=t;}
  else{try{abs=new URL(t,D).href}catch(e){return u}}
  var p=abs.slice(B.length).split(/[?#]/)[0];
  try{p=decodeURIComponent(p)}catch(e){return u}
  var hit=Object.prototype.hasOwnProperty.call(M,p)?M[p]:null;
  if(!hit)return u;
  var h=abs.indexOf('#');
  return h>=0?hit+abs.slice(h):hit;
}
window.__alrauneFile=to;
var f=window.fetch;
if(f)window.fetch=function(i,o){
  if(typeof Request!=='undefined'&&i instanceof Request){var n=to(i.url);return f.call(this,n!==i.url?new Request(n,i):i,o)}
  return f.call(this,to(i),o)};
var xo=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=to(u);return xo.apply(this,a)};
function prop(C,n){if(!C)return;var d=Object.getOwnPropertyDescriptor(C.prototype,n);if(!d||!d.set)return;
  Object.defineProperty(C.prototype,n,{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,to(v))}})}
prop(window.HTMLImageElement,'src');prop(window.HTMLMediaElement,'src');prop(window.HTMLSourceElement,'src');
prop(window.HTMLScriptElement,'src');prop(window.HTMLLinkElement,'href');prop(window.HTMLVideoElement,'poster');
prop(window.HTMLTrackElement,'src');prop(window.HTMLEmbedElement,'src');prop(window.HTMLObjectElement,'data');
prop(window.HTMLInputElement,'src');
var sa=Element.prototype.setAttribute;
Element.prototype.setAttribute=function(n,v){var k=String(n).toLowerCase();
  if(k==='src'||k==='poster'||k==='data'||k==='xlink:href'||(k==='href'&&this.localName!=='a'))v=to(v);
  return sa.call(this,n,v)};
var sans=Element.prototype.setAttributeNS;
Element.prototype.setAttributeNS=function(ns,n,v){var k=String(n).toLowerCase();if(k==='href'||k==='xlink:href')v=to(v);return sans.call(this,ns,n,v)};
if(window.Audio){var A=window.Audio;window.Audio=function(u){return u===undefined?new A():new A(to(u))};window.Audio.prototype=A.prototype}
['Worker','SharedWorker'].forEach(function(k){var W=window[k];if(!W)return;
  var N=function(u,o){return new W(to(u),o)};N.prototype=W.prototype;window[k]=N});
if(window.FontFace){var FF=window.FontFace;
  window.FontFace=function(fam,src,d){if(typeof src==='string')src=src.replace(/url\\(\\s*(["']?)([^"')]+)\\1\\s*\\)/gi,function(m,q,r){var n=to(r);return n!==r?'url("'+n+'")':m});return new FF(fam,src,d)};
  window.FontFace.prototype=FF.prototype}
})();`
}

/**
 * Prepare the page's HTML for the frame. path: path of the page in the version folder (e.g. boards/start.html), files:
 * files of the link. Returns the rewritten HTML; unchanged without files.
 */
export function preparePage(html, path, files, env = globalThis) {
  if (!files || typeof files !== 'object' || !Object.keys(files).length || typeof env.DOMParser !== 'function') return html
  const docUrl = VFS_BASE + String(path || 'index.html').split('/').map(encodeURIComponent).join('/')
  const vfs = createVfs(files, env)
  // create all files in advance: the mediator needs the table synchronously (image src, XHR …)
  const table = {}
  for (const p of Object.keys(files)) {
    const u = vfs.blobOf(p)
    if (u) table[p] = u
  }
  const map = (ref) => vfs.urlFor(resolveVirtual(ref, docUrl))
  const doc = new env.DOMParser().parseFromString(html, 'text/html')
  for (const b of doc.querySelectorAll('base')) b.remove()
  for (const [tag, attrs] of URL_ATTRS)
    for (const el of doc.getElementsByTagName(tag))
      for (const a of attrs) {
        const v = el.getAttribute(a)
        if (v === null) continue
        const to = map(v)
        if (to) el.setAttribute(a, to)
      }
  for (const el of doc.querySelectorAll('[srcset]')) el.setAttribute('srcset', rewriteSrcset(el.getAttribute('srcset'), map))
  for (const el of doc.querySelectorAll('[style]')) el.setAttribute('style', rewriteCss(el.getAttribute('style'), map))
  for (const el of doc.querySelectorAll('style')) el.textContent = rewriteCss(el.textContent, map)
  for (const el of doc.querySelectorAll('script:not([src])')) {
    const type = (el.getAttribute('type') || '').trim().toLowerCase()
    if (type === 'importmap') {
      try {
        const m = JSON.parse(el.textContent)
        const fix = (o) => {
          if (!o || typeof o !== 'object') return
          for (const k of Object.keys(o)) if (typeof o[k] === 'string') o[k] = map(o[k]) || o[k]
        }
        fix(m.imports)
        if (m.scopes && typeof m.scopes === 'object') for (const s of Object.keys(m.scopes)) fix(m.scopes[s])
        el.textContent = JSON.stringify(m)
      } catch {
        /* invalid import map stays as it is */
      }
    } else if (type === 'module') el.textContent = rewriteModule(el.textContent, docUrl, map)
  }
  const shim = doc.createElement('script')
  shim.textContent = shimSource(table, docUrl)
  const head = doc.head || doc.documentElement
  head.insertBefore(shim, head.firstChild)
  const dt = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : '<!DOCTYPE html>'
  return dt + doc.documentElement.outerHTML
}
