#!/usr/bin/env node
// Native-Messaging-Host der Alraune-Chrome-Erweiterung: reicht Nachrichten zwischen der Erweiterung (stdio, je Nachricht
// 4 Byte Länge + JSON) und der laufenden Alraune-App (Unix-Socket bzw. unter Windows benannte Pipe, eine JSON-Zeile je Nachricht) durch.
//
// Chrome startet dieses Programm nur für die in allowed_origins eingetragene Erweiterung. Der Socket liegt im
// App-Datenordner (nur für den Nutzer zugänglich); zusätzlich weist sich der Host mit dem Kopplungs-Token aus der
// Konfigurationsdatei aus (ALRAUNE_BRIDGE_CONFIG, gesetzt vom Start-Skript, das Alraune beim Einrichten schreibt).
// Die Erweiterung selbst bekommt das Token nie zu sehen. Ohne Abhängigkeiten, läuft mit Node oder ELECTRON_RUN_AS_NODE.
//
// Gegenseitiger Nachweis statt Token im Klartext (wichtig für die benannte Pipe unter Windows, deren Name vorhersagbar
// ist): Host schickt {type:'auth', nonce}, Alraune antwortet mit {type:'auth', nonce, proof: HMAC(token, 'app|'+nonce)}.
// Erst wenn das stimmt, kommt hello mit proof = HMAC(token, 'host|'+nonce von Alraune). Wer die Pipe vorher anlegt,
// sieht so nur Zufallszahlen und HMACs, nie das Token.
'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')

function proof(token, role, nonce) {
  return crypto.createHmac('sha256', token).update(`${role}|${nonce}`).digest('hex')
}

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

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
  // Windows: benannte Pipe (\\.\pipe\…), kein Ordner zum Prüfen. Wer sie vorher anlegt, bekommt trotzdem kein Token:
  // die Anmeldung läuft über HMAC-Nachweise (siehe oben und docs/DISTRIBUTING-EXTENSIONS.md)
  if (socket.startsWith('\\\\.\\pipe\\')) return true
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
  /** Zufallszahl von Alraune (aus deren auth-Antwort) */
  let appNonce = null
  /** hello ist auf dieser Verbindung raus: erst dann dürfen andere Nachrichten folgen (sonst trennt Alraune) */
  let ready = false
  const queue = []
  let retry = null
  const sendHello = (s) => {
    s.write(JSON.stringify({ ...hello, proof: proof(config.token, 'host', appNonce) }) + '\n')
    ready = true
    for (const q of queue.splice(0)) s.write(JSON.stringify(q) + '\n')
  }

  const toApp = (msg) => {
    if (ready && sock) sock.write(JSON.stringify(msg) + '\n')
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
    const myNonce = crypto.randomBytes(32).toString('hex')
    // Antwortet niemand auf auth (fremde Pipe, hängende App), nicht ewig warten: trennen, lost() versucht es neu
    const authTimer = setTimeout(() => {
      if (!connected) s.destroy()
    }, 5000)
    s.on('connect', () => s.write(JSON.stringify({ type: 'auth', nonce: myNonce }) + '\n'))
    // „verbunden“ erst, wenn Alraune sich ausgewiesen (auth) und unseren Nachweis angenommen hat (welcome)
    s.on('data', lineDecoder((m) => {
      if (!connected) {
        if (!m || m.type !== 'auth' || typeof m.nonce !== 'string' || !sameHex(m.proof, proof(config.token, 'app', myNonce))) {
          s.destroy()
          return
        }
        clearTimeout(authTimer)
        appNonce = m.nonce
        connected = true
        if (hello) sendHello(s)
        return
      }
      if (m && m.type === 'welcome') send({ type: 'status', app: true })
      send(m)
    }))
    const lost = () => {
      clearTimeout(authTimer)
      if (sock !== s) return
      const was = connected
      connected = false
      ready = false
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
          if (typeof msg.location === 'string') hello.location = msg.location.slice(0, 1000)
          if (connected && sock) sendHello(sock)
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
module.exports = { encodeNative, nativeDecoder, lineDecoder, proof }
