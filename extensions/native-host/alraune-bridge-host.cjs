#!/usr/bin/env node
// Native Messaging host of the Alraune Chrome extension: passes messages between the extension (stdio, per message
// 4 bytes length + JSON) and the running Alraune app (Unix socket, or a named pipe on Windows, one JSON line per message).
//
// Chrome starts this program only for the extension listed in allowed_origins. The socket lives in the
// app data folder (accessible only to the user); in addition the host identifies itself with the pairing token from the
// config file (ALRAUNE_BRIDGE_CONFIG, set by the launcher script that Alraune writes during setup).
// The extension itself never gets to see the token. No dependencies, runs with Node or ELECTRON_RUN_AS_NODE.
//
// Mutual proof instead of a plaintext token (important for the named pipe on Windows, whose name is predictable):
// host sends {type:'auth', nonce}, Alraune replies with {type:'auth', nonce, proof: HMAC(token, 'app|'+nonce)}.
// Only if that checks out does hello follow with proof = HMAC(token, 'host|'+nonce from Alraune). Whoever creates the
// pipe beforehand thus only sees random numbers and HMACs, never the token.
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

/** Package a message for Chrome (length as uint32, little endian). */
function encodeNative(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length, 0)
  return Buffer.concat([head, body])
}

/** Reads messages from Chrome's stdin stream. Returns a buffer processor. */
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

/** Line decoder for the socket to the app. */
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
        /* discard broken line */
      }
    }
  }
}

/** Only talk to a socket in its own folder (no symlink, owned by us) – otherwise a stranger would get the token. */
function ownDir(socket) {
  // Windows: named pipe (\\.\pipe\…), no folder to check. Whoever creates it beforehand still gets no token:
  // sign-in runs via HMAC proofs (see above and docs/DISTRIBUTING-EXTENSIONS.md)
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
  /** Random number from Alraune (from its auth reply) */
  let appNonce = null
  /** hello has been sent on this connection: only then may other messages follow (otherwise Alraune disconnects) */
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
    // If nobody answers auth (foreign pipe, hung app), do not wait forever: disconnect, lost() retries
    const authTimer = setTimeout(() => {
      if (!connected) s.destroy()
    }, 5000)
    s.on('connect', () => s.write(JSON.stringify({ type: 'auth', nonce: myNonce }) + '\n'))
    // "connected" only once Alraune has identified itself (auth) and accepted our proof (welcome)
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
          // Only insert the token here; whatever the extension itself sends as a token does not count
          hello = { type: 'hello', extensionVersion: String(msg.extensionVersion || ''), protocol: Number(msg.protocol) || 0 }
          if (typeof msg.browser === 'string') hello.browser = msg.browser.slice(0, 60)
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
