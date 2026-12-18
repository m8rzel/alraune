// Kleiner Markdown-Leser für die Web-Ansicht der Links. Bewusst ohne HTML: parseMarkdown liefert einen Baum aus
// einfachen Objekten, toDom baut daraus Elemente nur mit createElement/textContent. Roh-HTML im Text bleibt Text.
// Links nur mit http(s) oder mailto; Bilder werden nicht geladen (CSP img-src 'self', kein Nachladen von außen),
// sondern als Verweis gezeigt. Unterstützt: Überschriften, Absätze, Listen (auch verschachtelt, Aufgaben), Zitate,
// Code-Blöcke, Tabellen, Trennlinien, `Code`, **fett**, *kursiv*, ~~durchgestrichen~~, [Text](Adresse), Autolinks.

const SAFE_URL = /^(https?:\/\/|mailto:)/i

/** @typedef {{ t: string, [k: string]: unknown }} MdNode */

/** Inline-Text → Knoten (text, code, strong, em, del, link, br) */
export function parseInline(src) {
  const out = []
  let buf = ''
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf })
    buf = ''
  }
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const rest = src.slice(i)
    // Escape
    if (c === '\\' && i + 1 < src.length && /[\\`*_{}\[\]()#+\-.!~|>]/.test(src[i + 1])) {
      buf += src[i + 1]
      i += 2
      continue
    }
    // Code
    if (c === '`') {
      const m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest)
      if (m) {
        flush()
        out.push({ t: 'code', v: m[2].replace(/^ (.*) $/, '$1') })
        i += m[0].length
        continue
      }
    }
    // Bild → Verweis (wird nie geladen)
    if (c === '!' && src[i + 1] === '[') {
      const m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest)
      if (m) {
        flush()
        const label = `Bild: ${m[1] || m[2]}`
        out.push(SAFE_URL.test(m[2]) ? { t: 'link', href: m[2], children: [{ t: 'text', v: label }] } : { t: 'text', v: `[${label}]` })
        i += m[0].length
        continue
      }
    }
    // Link
    if (c === '[') {
      const m = /^\[((?:[^\[\]]|\[[^\]]*\])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest)
      if (m) {
        flush()
        const children = parseInline(m[1])
        out.push(SAFE_URL.test(m[2]) ? { t: 'link', href: m[2], children } : { t: 'span', children })
        i += m[0].length
        continue
      }
    }
    // Autolink
    if ((c === 'h' || c === '<') && /^<?https?:\/\//i.test(rest) && (i === 0 || /[\s(]/.test(src[i - 1]) || c === '<')) {
      const m = /^<?(https?:\/\/[^\s<>]+?)([.,;:!?)]*)(>|(?=\s|$))/i.exec(rest)
      if (m) {
        flush()
        out.push({ t: 'link', href: m[1], children: [{ t: 'text', v: m[1] }] })
        if (m[2]) buf += m[2]
        i += m[0].length
        continue
      }
    }
    // fett / kursiv / durchgestrichen
    if (c === '*' || c === '_' || c === '~') {
      const word = c === '_' && i > 0 && /\w/.test(src[i - 1])
      if (!word) {
        const strong = new RegExp(`^(\\${c}\\${c})(?=\\S)([\\s\\S]*?\\S)\\1`).exec(rest)
        if (strong && (c !== '_' || !/\w/.test(src[i + strong[0].length] ?? ''))) {
          flush()
          out.push({ t: c === '~' ? 'del' : 'strong', children: parseInline(strong[2]) })
          i += strong[0].length
          continue
        }
        if (c !== '~') {
          const em = new RegExp(`^\\${c}(?=[^\\s${c}])([\\s\\S]*?[^\\s${c}])\\${c}(?!\\${c})`).exec(rest)
          if (em && (c !== '_' || !/\w/.test(src[i + em[0].length] ?? ''))) {
            flush()
            out.push({ t: 'em', children: parseInline(em[1]) })
            i += em[0].length
            continue
          }
        }
      }
    }
    if (c === '\n') {
      flush()
      out.push({ t: 'br' })
      i++
      continue
    }
    buf += c
    i++
  }
  flush()
  return out
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))

const isBlockStart = (line) => FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || ITEM.test(line)

/** Markdown-Text → Block-Knoten */
export function parseMarkdown(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n')
  return parseBlocks(lines)
}

function parseBlocks(lines) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    // Code-Block
    const fence = FENCE.exec(line)
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`)
      const body = []
      i++
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++])
      i++
      out.push({ t: 'pre', lang: fence[2] || '', v: body.join('\n') })
      continue
    }
    // eingerückter Code (4 Leerzeichen) nur am Blockanfang
    if (/^( {4}|\t)/.test(line) && !ITEM.test(line)) {
      const body = []
      while (i < lines.length && (/^( {4}|\t)/.test(lines[i]) || !lines[i].trim())) body.push(lines[i++].replace(/^( {4}|\t)/, ''))
      while (body.length && !body[body.length - 1].trim()) body.pop()
      out.push({ t: 'pre', lang: '', v: body.join('\n') })
      continue
    }
    const h = HEADING.exec(line)
    if (h) {
      out.push({ t: 'h', level: h[1].length, children: parseInline(h[2]) })
      i++
      continue
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' })
      i++
      continue
    }
    if (QUOTE.test(line)) {
      const body = []
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !isBlockStart(lines[i]))) body.push(lines[i++].replace(QUOTE, ''))
      out.push({ t: 'quote', children: parseBlocks(body) })
      continue
    }
    if (ITEM.test(line)) {
      const r = parseList(lines, i)
      out.push(r.node)
      i = r.next
      continue
    }
    // Tabelle: Kopfzeile + Trennzeile
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line)
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''))
      const rows = []
      i += 2
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]))
      out.push({
        t: 'table',
        align,
        head: head.map((c) => parseInline(c)),
        rows: rows.map((r) => head.map((_, k) => parseInline(r[k] ?? ''))),
      })
      continue
    }
    // Absatz
    const body = [line.trim()]
    i++
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])))
      body.push(lines[i++].trim())
    out.push({ t: 'p', children: parseInline(body.join('\n')) })
  }
  return out
}

/** Liste ab Zeile i; tiefer eingerückte Zeilen gehören zum Eintrag (verschachtelte Listen, Fortsetzungen) */
function parseList(lines, start) {
  const first = ITEM.exec(lines[start])
  const indent = first[1].length
  const ordered = /\d/.test(first[2])
  const node = { t: ordered ? 'ol' : 'ul', start: ordered ? parseInt(first[2], 10) : 1, items: [] }
  let i = start
  while (i < lines.length) {
    const m = ITEM.exec(lines[i])
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break
    const body = [m[3]]
    i++
    while (i < lines.length) {
      const l = lines[i]
      if (!l.trim()) {
        // Leerzeile: Eintrag geht weiter, wenn danach eingerückt fortgesetzt wird
        const next = lines[i + 1]
        if (next !== undefined && next.trim() && next.length - next.trimStart().length > indent) {
          body.push('')
          i++
          continue
        }
        break
      }
      const sub = ITEM.exec(l)
      if (sub && sub[1].length <= indent) break
      if (!sub && l.length - l.trimStart().length <= indent && isBlockStart(l)) break
      body.push(l.slice(Math.min(indent + 2, l.length - l.trimStart().length)))
      i++
    }
    let check = null
    const task = /^\[([ xX])\]\s+/.exec(body[0])
    if (task) {
      check = task[1] !== ' '
      body[0] = body[0].slice(task[0].length)
    }
    const blocks = parseBlocks(body)
    // einfacher Eintrag: nur ein Absatz → ohne <p>
    const children = blocks.length === 1 && blocks[0].t === 'p' ? blocks[0].children : null
    node.items.push({ check, inline: children, blocks: children ? [] : blocks })
    // Leerzeilen zwischen Einträgen derselben Liste überspringen
    while (i < lines.length && !lines[i].trim() && lines[i + 1] !== undefined && ITEM.test(lines[i + 1]) && ITEM.exec(lines[i + 1])[1].length === indent) i++
  }
  return { node, next: i }
}

/** Knoten → DOM (nur createElement/textContent; doc = document) */
export function toDom(doc, nodes) {
  const frag = doc.createDocumentFragment()
  for (const n of nodes) frag.append(node(doc, n))
  return frag
}

function el(doc, tag, children) {
  const e = doc.createElement(tag)
  if (children) e.append(toDom(doc, children))
  return e
}

function node(doc, n) {
  switch (n.t) {
    case 'text':
      return doc.createTextNode(n.v)
    case 'br':
      return doc.createElement('br')
    case 'code': {
      const e = doc.createElement('code')
      e.textContent = n.v
      return e
    }
    case 'strong':
    case 'em':
    case 'del':
    case 'span':
      return el(doc, n.t, n.children)
    case 'link': {
      const a = el(doc, 'a', n.children)
      a.href = n.href
      a.rel = 'noopener noreferrer nofollow'
      a.target = '_blank'
      return a
    }
    case 'p':
      return el(doc, 'p', n.children)
    case 'h':
      // h1 ist der Titel der Seite, h2 die Unterhaltung: Überschriften im Text ab h3
      return el(doc, `h${Math.min(6, n.level + 2)}`, n.children)
    case 'hr':
      return doc.createElement('hr')
    case 'quote':
      return el(doc, 'blockquote', n.children)
    case 'pre': {
      const pre = doc.createElement('pre')
      const code = doc.createElement('code')
      code.textContent = n.v
      if (n.lang) pre.dataset.lang = n.lang
      pre.append(code)
      return pre
    }
    case 'ul':
    case 'ol': {
      const list = doc.createElement(n.t)
      if (n.t === 'ol' && n.start !== 1) list.start = n.start
      for (const it of n.items) {
        const li = doc.createElement('li')
        if (it.check !== null) {
          li.className = 'task'
          const box = doc.createElement('input')
          box.type = 'checkbox'
          box.checked = it.check
          box.disabled = true
          li.append(box)
        }
        li.append(it.inline ? toDom(doc, it.inline) : toDom(doc, it.blocks))
        list.append(li)
      }
      return list
    }
    case 'table': {
      const wrap = doc.createElement('div')
      wrap.className = 'table'
      const table = doc.createElement('table')
      const thead = doc.createElement('thead')
      const tr = doc.createElement('tr')
      n.head.forEach((c, k) => {
        const th = el(doc, 'th', c)
        if (n.align[k]) th.className = `align-${n.align[k]}`
        tr.append(th)
      })
      thead.append(tr)
      const tbody = doc.createElement('tbody')
      for (const r of n.rows) {
        const row = doc.createElement('tr')
        r.forEach((c, k) => {
          const td = el(doc, 'td', c)
          if (n.align[k]) td.className = `align-${n.align[k]}`
          row.append(td)
        })
        tbody.append(row)
      }
      table.append(thead, tbody)
      wrap.append(table)
      return wrap
    }
    default:
      return doc.createTextNode('')
  }
}
