// Kleiner ZIP-Schreiber für den Konto-Export: nur „stored“ (ohne Kompression – die Inhalte sind Chiffrat und
// komprimieren ohnehin nicht), Größe und CRC im Datendeskriptor hinter den Daten, damit sich große Dateien streamen
// lassen. Ohne ZIP64: höchstens 65 535 Einträge und 4 GiB je Datei bzw. Archiv.
import { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'

export type ZipSource = Uint8Array | string | AsyncIterable<Uint8Array>
export interface ZipEntry {
  name: string
  data: ZipSource | (() => ZipSource | Promise<ZipSource>)
}

const MAX = 0xffffffff
const FLAGS = 0x0008 | 0x0800 // Datendeskriptor folgt, Namen in UTF-8

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

async function* chunks(src: ZipSource): AsyncIterable<Uint8Array> {
  if (typeof src === 'string') yield Buffer.from(src, 'utf8')
  else if (src instanceof Uint8Array) yield src
  else yield* src
}

/** Einträge nacheinander als ZIP-Strom; `entries` darf ein asynchroner Generator sein (Inhalte erst beim Schreiben laden) */
export function zipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, now = new Date()): Readable {
  const { time, date } = dosTime(now)
  async function* gen(): AsyncGenerator<Buffer> {
    const central: Buffer[] = []
    let offset = 0
    let count = 0
    for await (const e of entries) {
      if (++count > 0xffff) throw new Error('Zu viele Dateien für ein ZIP ohne ZIP64')
      const name = Buffer.from(e.name.replace(/^\/+/, ''), 'utf8')
      if (name.length === 0 || name.length > 0xffff) throw new Error('Ungültiger Dateiname im ZIP')
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(FLAGS, 6)
      local.writeUInt16LE(0, 8) // stored
      local.writeUInt16LE(time, 10)
      local.writeUInt16LE(date, 12)
      // CRC und Größen: 0, stehen im Datendeskriptor
      local.writeUInt16LE(name.length, 26)
      const start = offset
      yield local
      yield name
      offset += 30 + name.length
      let crc = 0
      let size = 0
      const src = typeof e.data === 'function' ? await e.data() : e.data
      for await (const c of chunks(src)) {
        if (c.length === 0) continue
        crc = crc32(c, crc)
        size += c.length
        if (size > MAX) throw new Error('Datei zu groß für ein ZIP ohne ZIP64')
        yield Buffer.from(c.buffer, c.byteOffset, c.byteLength)
      }
      const desc = Buffer.alloc(16)
      desc.writeUInt32LE(0x08074b50, 0)
      desc.writeUInt32LE(crc >>> 0, 4)
      desc.writeUInt32LE(size, 8)
      desc.writeUInt32LE(size, 12)
      yield desc
      offset += size + 16
      if (offset > MAX) throw new Error('Archiv zu groß für ein ZIP ohne ZIP64')
      const cd = Buffer.alloc(46)
      cd.writeUInt32LE(0x02014b50, 0)
      cd.writeUInt16LE(20, 4)
      cd.writeUInt16LE(20, 6)
      cd.writeUInt16LE(FLAGS, 8)
      cd.writeUInt16LE(0, 10)
      cd.writeUInt16LE(time, 12)
      cd.writeUInt16LE(date, 14)
      cd.writeUInt32LE(crc >>> 0, 16)
      cd.writeUInt32LE(size, 20)
      cd.writeUInt32LE(size, 24)
      cd.writeUInt16LE(name.length, 28)
      cd.writeUInt32LE(start, 42)
      central.push(cd, name)
    }
    const cdBuf = Buffer.concat(central)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(count, 8)
    end.writeUInt16LE(count, 10)
    end.writeUInt32LE(cdBuf.length, 12)
    end.writeUInt32LE(offset, 16)
    yield cdBuf
    yield end
  }
  return Readable.from(gen(), { objectMode: false })
}

/** Gegenstück zum Prüfen (Tests): liest das zentrale Verzeichnis und liefert Name → Inhalt; prüft die CRC */
export function readZip(buf: Buffer): Map<string, Buffer> {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('Kein ZIP')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Zentrales Verzeichnis beschädigt')
    const crc = buf.readUInt32LE(p + 16)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const at = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const lname = buf.readUInt16LE(at + 26)
    const lextra = buf.readUInt16LE(at + 28)
    const data = buf.subarray(at + 30 + lname + lextra, at + 30 + lname + lextra + size)
    if ((crc32(data) >>> 0) !== crc) throw new Error(`CRC passt nicht: ${name}`)
    out.set(name, Buffer.from(data))
    p += 46 + nameLen + extra + comment
  }
  return out
}
