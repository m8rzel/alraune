#!/usr/bin/env node
// Native-Messaging-Host der Alraune-Chrome-Erweiterung: reicht Nachrichten zwischen der Erweiterung (stdio, je Nachricht
// 4 Byte Länge + JSON) und der laufenden Alraune-App (Unix-Socket, eine JSON-Zeile je Nachricht) durch.
//
// Chrome startet dieses Programm nur für die in allowed_origins eingetragene Erweiterung. Der Socket liegt im
// App-Datenordner (nur für den Nutzer zugänglich); zusätzlich weist sich der Host mit dem Kopplungs-Token aus der
// Konfigurationsdatei aus (ALRAUNE_BRIDGE_CONFIG, gesetzt vom Start-Skript, das Alraune beim Einrichten schreibt).
// Die Erweiterung selbst bekommt das Token nie zu sehen. Ohne Abhängigkeiten, läuft mit Node oder ELECTRON_RUN_AS_NODE.
'use strict'
const fs = require('node:fs')
const net = require('node:net')

const MAX = 900_000

/** Eine Nachricht für Chrome verpacken (Länge als uint32, little endian). */
function encodeNative(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length, 0)
  return Buffer.concat([head, body])
}

/** Liest Nachrichten aus dem stdin-Strom von Chrome. Gibt einen Puffer-Verarbeiter zurück. */
function nativeDecoder(onMessage, onError) {
  let buf = Buffer.alloc(0)
  return (chunk) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0)
      if (len > MAX) {
        onError(new Error('Nachricht zu groß'))
        buf = Buffer.alloc(0)
        return
      }
      if (buf.length < 4 + len) return
      const body = buf.subarray(4, 4 + len)
      buf = buf.subarray(4 + len)
      try {
        onMessage(JSON.parse(body.toString('utf8')))
      } catch (err) {
        onError(err)
      }
    }
  }
}

/** Zeilen-Decoder für den Socket zur App. */
function lineDecoder(onMessage) {
  let buf = ''
  return (chunk) => {
    buf += chunk
    if (buf.length > MAX * 2) buf = ''
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      try {
        onMessage(JSON.parse(line))
      } catch {
        /* kaputte Zeile verwerfen */
      }
    }
  }
}

/** Nur mit einem Socket in einem eigenen Ordner sprechen (kein Symlink, gehört uns) – sonst bekäme ein Fremder das Token. */
function ownDir(socket) {
  try {
    const st = fs.lstatSync(require('node:path').dirname(socket))
    return st.isDirectory() && !st.isSymbolicLink() && (typeof process.getuid !== 'function' || st.uid === process.getuid())
  } catch {
    return false
  }
}

function readConfig(path) {
  const c = JSON.parse(fs.readFileSync(path, 'utf8'))
  if (typeof c.socket !== 'string' || typeof c.token !== 'string') throw new Error('Konfiguration unvollständig')
  return c
}

function main() {
  const send = (obj) => process.stdout.write(encodeNative(obj))
  let config = null
  try {
    config = readConfig(process.env.ALRAUNE_BRIDGE_CONFIG || '')
  } catch {
    send({ type: 'status', app: false, reason: 'not-configured' })
  }
  let sock = null
  let connected = false
  let hello = null
  const queue = []
  let retry = null

  const toApp = (msg) => {
    if (connected && sock) sock.write(JSON.stringify(msg) + '\n')
    else if (queue.length < 50) queue.push(msg)
  }

  const connect = () => {
    retry = null
    if (!config) return
    if (!ownDir(config.socket)) {
      send({ type: 'status', app: false, reason: 'not-running' })
      retry = setTimeout(connect, 5000)
      return
    }
    const s = net.createConnection(config.socket)
    sock = s
    s.setEncoding('utf8')
    s.on('connect', () => {
      connected = true
      if (hello) s.write(JSON.stringify({ ...hello, token: config.token }) + '\n')
      for (const m of queue.splice(0)) s.write(JSON.stringify(m) + '\n')
    })
    // „verbunden“ erst, wenn Alraune das Token angenommen hat (welcome)
    s.on('data', lineDecoder((m) => {
      if (m && m.type === 'welcome') send({ type: 'status', app: true })
      send(m)
    }))
    const lost = () => {
      if (sock !== s) return
      const was = connected
      connected = false
      sock = null
      if (was) send({ type: 'status', app: false, reason: 'app-closed' })
      else send({ type: 'status', app: false, reason: 'not-running' })
      if (!retry) retry = setTimeout(connect, 2000)
    }
    s.on('error', lost)
    s.on('close', lost)
  }

  process.stdin.on(
    'data',
    nativeDecoder(
      (msg) => {
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'hello') {
          // Token nur hier einsetzen; was die Erweiterung selbst als Token schickt, zählt nicht
          hello = { type: 'hello', extensionVersion: String(msg.extensionVersion || ''), protocol: Number(msg.protocol) || 0 }
          if (connected && sock) sock.write(JSON.stringify({ ...hello, token: config.token }) + '\n')
          return
        }
        toApp(msg)
      },
      () => {}
    )
  )
  process.stdin.on('end', () => process.exit(0))
  connect()
}

if (require.main === module) main()
module.exports = { encodeNative, nativeDecoder, lineDecoder }
