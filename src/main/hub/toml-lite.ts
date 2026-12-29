// Small TOML reader for the subset that ~/.codex/config.toml uses: [tables."with dot"], [[arrays of tables]],
// key = "basic" | 'literal' | """multi-line""" | '''multi-line''' | number | true/false | [arrays, also multi-line] | { inline = "tables" }.
// Date/time are read as text. On anything unknown: error with line number (the import then reports the file as unreadable).

type Tbl = Record<string, unknown>
/** Without a prototype: keys like __proto__ or hasOwnProperty from foreign project files stay plain entries. */
const newTable = (): Tbl => Object.create(null) as Tbl

/** Syntax error in a configuration file: only the position, never the content (the file may contain secrets). */
export class ConfigSyntaxError extends Error {
  constructor(
    readonly line: number,
    readonly column: number
  ) {
    super(`Syntax error in line ${line}, column ${column}`)
  }
}

function positionOf(src: string, offset: number): { line: number; column: number } {
  const before = src.slice(0, Math.max(0, Math.min(offset, src.length)))
  const nl = before.lastIndexOf('\n')
  return { line: before.split('\n').length, column: before.length - nl }
}

export function parseTomlLite(src: string): Tbl {
  const root = newTable()
  let cur: Tbl = root
  let i = 0
  const n = src.length
  // Message text deliberately discarded: only line/column go outside
  const err = (_m: string) => {
    const p = positionOf(src, i)
    return new ConfigSyntaxError(p.line, p.column)
  }
  const ws = () => {
    while (i < n && (src[i] === ' ' || src[i] === '\t')) i++
  }
  const wsNl = () => {
    for (;;) {
      while (i < n && /[ \t\r\n]/.test(src[i])) i++
      if (src[i] === '#') while (i < n && src[i] !== '\n') i++
      else break
    }
  }
  const eol = () => {
    ws()
    if (src[i] === '#') while (i < n && src[i] !== '\n') i++
    if (src[i] === '\r') i++
    if (i < n && src[i] !== '\n') throw err('End of line expected')
    i++
  }
  const bareKey = () => {
    const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i, i + 200))
    if (!m) throw err('Key expected')
    i += m[0].length
    return m[0]
  }
  const basicStr = (): string => {
    // i points past the opening "
    let out = ''
    while (i < n && src[i] !== '"') {
      if (src[i] === '\n') throw err('Line break in string')
      if (src[i] === '\\') {
        const c = src[i + 1]
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' }
        if (c in map) {
          out += map[c]
          i += 2
        } else if (c === 'u' || c === 'U') {
          const len = c === 'u' ? 4 : 8
          out += String.fromCodePoint(parseInt(src.slice(i + 2, i + 2 + len), 16))
          i += 2 + len
        } else throw err('Unknown escape')
      } else out += src[i++]
    }
    i++
    return out
  }
  const key = (): string => {
    if (src[i] === '"') {
      i++
      return basicStr()
    }
    if (src[i] === "'") {
      const e = src.indexOf("'", i + 1)
      if (e < 0) throw err('Unterminated key')
      const k = src.slice(i + 1, e)
      i = e + 1
      return k
    }
    return bareKey()
  }
  const keyPath = (): string[] => {
    const parts = [key()]
    for (;;) {
      ws()
      if (src[i] !== '.') return parts
      i++
      ws()
      parts.push(key())
    }
  }
  const value = (): unknown => {
    const c = src[i]
    if (src.startsWith('"""', i)) {
      i += 3
      if (src[i] === '\n') i++
      const e = src.indexOf('"""', i)
      if (e < 0) throw err('Unterminated string')
      const raw = src.slice(i, e)
      i = e + 3
      return raw.replace(/\\\r?\n\s*/g, '').replace(/\\(["\\nt])/g, (_, x) => ({ n: '\n', t: '\t' })[x as 'n' | 't'] ?? x)
    }
    if (src.startsWith("'''", i)) {
      i += 3
      if (src[i] === '\n') i++
      const e = src.indexOf("'''", i)
      if (e < 0) throw err('Unterminated string')
      const raw = src.slice(i, e)
      i = e + 3
      return raw
    }
    if (c === '"') {
      i++
      return basicStr()
    }
    if (c === "'") {
      const e = src.indexOf("'", i + 1)
      if (e < 0) throw err('Unterminated string')
      const v = src.slice(i + 1, e)
      i = e + 1
      return v
    }
    if (c === '[') {
      i++
      const arr: unknown[] = []
      for (;;) {
        wsNl()
        if (src[i] === ']') {
          i++
          return arr
        }
        arr.push(value())
        wsNl()
        if (src[i] === ',') i++
        else if (src[i] !== ']') throw err('expected "," or "]"')
      }
    }
    if (c === '{') {
      i++
      const t = newTable()
      ws()
      if (src[i] === '}') {
        i++
        return t
      }
      for (;;) {
        ws()
        const kp = keyPath()
        ws()
        if (src[i] !== '=') throw err('expected "="')
        i++
        ws()
        setPath(t, kp, value())
        ws()
        if (src[i] === ',') i++
        else if (src[i] === '}') {
          i++
          return t
        } else throw err('expected "," or "}"')
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i, i + 100))
    if (!m) throw err('Value expected')
    const w = m[0]
    if (!/^(true|false|[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?|0x[0-9a-fA-F_]+|\d{4}-\d{2}-\d{2}.*|\d{2}:\d{2}(:\d{2}(\.\d+)?)?|[+-]?(inf|nan))$/.test(w)) throw err('Unknown value') // position = start of the value
    i += w.length
    if (w === 'true') return true
    if (w === 'false') return false
    if (/^[+-]?(\d[\d_]*)(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(w)) return Number(w.replace(/_/g, ''))
    if (/^0x[0-9a-fA-F_]+$/.test(w)) return parseInt(w.slice(2).replace(/_/g, ''), 16)
    if (/^(\d{4}-\d{2}-\d{2}|\d{2}:)/.test(w)) return w
    if (/(inf|nan)$/.test(w)) return w.endsWith('nan') ? NaN : w[0] === '-' ? -Infinity : Infinity
    throw err('Unknown value')
  }
  function setPath(t: Tbl, kp: string[], v: unknown): void {
    let o = t
    for (const k of kp.slice(0, -1)) {
      if (o[k] === undefined) o[k] = newTable()
      if (typeof o[k] !== 'object' || Array.isArray(o[k])) throw err(`"${k}" is not a table`)
      o = o[k] as Tbl
    }
    o[kp[kp.length - 1]] = v
  }
  const table = (kp: string[], arrayOf: boolean): Tbl => {
    let o = root
    kp.forEach((k, idx) => {
      const last = idx === kp.length - 1
      if (last && arrayOf) {
        if (o[k] === undefined) o[k] = []
        const arr = o[k] as Tbl[]
        const t = newTable()
        arr.push(t)
        o = t
        return
      }
      if (o[k] === undefined) o[k] = newTable()
      const v = o[k]
      o = (Array.isArray(v) ? v[v.length - 1] : v) as Tbl
    })
    return o
  }

  for (;;) {
    wsNl()
    if (i >= n) break
    if (src[i] === '[') {
      const arrayOf = src[i + 1] === '['
      i += arrayOf ? 2 : 1
      ws()
      const kp = keyPath()
      ws()
      if (!src.startsWith(arrayOf ? ']]' : ']', i)) throw err('expected "]"')
      i += arrayOf ? 2 : 1
      cur = table(kp, arrayOf)
      eol()
      continue
    }
    const kp = keyPath()
    ws()
    if (src[i] !== '=') throw err('expected "="')
    i++
    ws()
    setPath(cur, kp, value())
    if (i < n) eol()
  }
  return root
}

/** JSON with comments (//, /* *\/) and trailing commas (OpenCode .jsonc). */
export function parseJsonc(src: string): unknown {
  // Replace comments and trailing commas with spaces, length and lines stay the same → the error position is correct
  let out = ''
  let i = 0
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < src.length) {
    const c = src[i]
    if (c === '"') {
      const start = i++
      while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1
      out += src.slice(start, ++i)
    } else if (c === '/' && src[i + 1] === '/') {
      const start = i
      while (i < src.length && src[i] !== '\n') i++
      out += blank(src.slice(start, i))
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      const end = e < 0 ? src.length : e + 2
      out += blank(src.slice(i, end))
      i = end
    } else out += src[i++]
  }
  return parseJson(out.replace(/,(\s*[}\]])/g, ' $1'))
}

/** JSON.parse, but errors only as ConfigSyntaxError with line/column (V8 otherwise quotes file excerpts). */
export function parseJson(src: string): unknown {
  try {
    return JSON.parse(src)
  } catch {
    const p = positionOf(src, jsonErrorOffset(src))
    throw new ConfigSyntaxError(p.line, p.column)
  }
}

/** Small strict JSON checker: returns the position of the first error. */
function jsonErrorOffset(s: string): number {
  let i = 0
  const fail = (): never => {
    throw i
  }
  const ws = () => {
    while (i < s.length && ' \t\r\n'.includes(s[i])) i++
  }
  const lit = (w: string) => (s.startsWith(w, i) ? (i += w.length) : fail())
  const str = () => {
    if (s[i] !== '"') fail()
    i++
    while (i < s.length && s[i] !== '"') {
      if (s.charCodeAt(i) < 0x20) fail()
      if (s[i] === '\\') {
        i++
        if (s[i] === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) fail()
          i += 4
        } else if (!'"\\/bfnrt'.includes(s[i] ?? '')) fail()
      }
      i++
    }
    if (i >= s.length) fail()
    i++
  }
  const value = (): void => {
    ws()
    const c = s[i]
    if (c === '{') {
      i++
      ws()
      if (s[i] === '}') return void i++
      for (;;) {
        ws()
        str()
        ws()
        if (s[i] !== ':') fail()
        i++
        value()
        ws()
        if (s[i] === ',') i++
        else if (s[i] === '}') return void i++
        else fail()
      }
    } else if (c === '[') {
      i++
      ws()
      if (s[i] === ']') return void i++
      for (;;) {
        value()
        ws()
        if (s[i] === ',') i++
        else if (s[i] === ']') return void i++
        else fail()
      }
    } else if (c === '"') str()
    else if (c === 't') lit('true')
    else if (c === 'f') lit('false')
    else if (c === 'n') lit('null')
    else {
      const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i))
      if (!m) fail()
      i += m![0].length
    }
  }
  try {
    value()
    ws()
    if (i < s.length) fail()
  } catch (e) {
    if (typeof e === 'number') return e
    throw e
  }
  return i
}
