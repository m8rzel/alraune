// Harness-Status an einem SSH-Ziel: installiert, Version, angemeldet? – nur lesend, nie ein Login.
// Ein Aufruf per runRemoteScript (derselbe Weg wie Prüfung und Läufe). Ausgabe zeilenweise „H<TAB>harness<TAB>key<TAB>wert“.
// Geheimnisse verlassen das Ziel nie: von Login-Dateien wird nur geprüft, ob sie da sind, bei Codex zusätzlich
// auth_mode und last_refresh (Zeitstempel) gelesen.
import type { RemoteHarnessStatus } from '@shared/api/locations'
import { getRepo } from '../context'
import { dirname } from 'node:path'
import { testHarnessBinary } from '../harness/util'
import { REMOTE_PATH_EXPORT, runRemoteScript, shq, type RemoteTarget } from './remote'
import { t } from '@shared/i18n'

type Hid = RemoteHarnessStatus['harness']
const ORDER: { id: Hid; bin: string }[] = [
  { id: 'claude-code', bin: 'claude' },
  { id: 'codex', bin: 'codex' },
  { id: 'gemini', bin: 'gemini' },
  { id: 'opencode', bin: 'opencode' },
  { id: 'grok', bin: 'grok' }
]

/**
 * `codex login status` meldet „Logged in“ auch, wenn das ChatGPT-Token längst nicht mehr erneuert werden kann.
 * Wurde es länger als so viele Tage nicht erneuert, gilt der Login als vermutlich abgelaufen.
 */
export const CODEX_STALE_DAYS = 30

/** Skript am Ziel (nur lesend). Jede CLI-Abfrage mit eigenem Zeitlimit per Hintergrundprozess + kill. */
export function remoteHarnessScript(fakeDir: string | null = null): string {
  return [
    REMOTE_PATH_EXPORT,
    // Test-Instanz: nur die Ersatz-Harness (Test-sshd läuft auf diesem Rechner), nie die echten CLIs
    // (alle fünf Namen liegen im Ersatz-Ordner, er steht vorn: command -v findet nur ihn; fehlt er am Ziel – ein echter
    // Host statt Test-sshd –, wird gar nichts geprüft)
    ...(fakeDir ? [`[ -d ${shq(fakeDir)} ] || exit 0`, `PATH=${shq(fakeDir)}:"$PATH"; export PATH`] : []),
    // q <sek> <befehl…>: Befehl mit Zeitlimit, stdin geschlossen (nie interaktiv)
    'q() { s=$1; shift; o=$(mktemp "${TMPDIR:-/tmp}/leitstand-h-XXXXXX") || return 1; "$@" </dev/null >"$o" 2>&1 & p=$!; ( sleep "$s"; kill -9 $p 2>/dev/null ) >/dev/null 2>&1 & w=$!; wait $p; r=$?; kill $w 2>/dev/null; head -c 2000 "$o"; rm -f "$o"; return $r; }',
    'e() { printf "H\\t%s\\t%s\\t%s\\n" "$1" "$2" "$(printf %s "$3" | tr "\\t\\n" "  ")"; }',
    'if p=$(command -v claude 2>/dev/null); then e claude-code path "$p"; e claude-code version "$(q 10 claude --version | head -n 1)"; e claude-code auth "$(q 10 claude auth status --json)"; fi',
    'if p=$(command -v codex 2>/dev/null); then e codex path "$p"; e codex version "$(q 10 codex --version | head -n 1)"; out=$(q 10 codex login status); e codex login "$?:$out";',
    '  a="${CODEX_HOME:-$HOME/.codex}/auth.json"; if [ -r "$a" ]; then e codex mode "$(sed -n \'s/.*"auth_mode"[ ]*:[ ]*"\\([^"]*\\)".*/\\1/p\' "$a" | head -n 1)"; e codex refreshed "$(sed -n \'s/.*"last_refresh"[ ]*:[ ]*"\\([^"]*\\)".*/\\1/p\' "$a" | head -n 1)"; fi; fi',
    'if p=$(command -v gemini 2>/dev/null); then e gemini path "$p"; e gemini version "$(q 10 gemini --version | head -n 1)"; [ -f "$HOME/.gemini/oauth_creds.json" ] && e gemini creds yes; fi',
    'if p=$(command -v opencode 2>/dev/null); then e opencode path "$p"; e opencode version "$(q 10 opencode --version | head -n 1)"; [ -f "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/auth.json" ] && e opencode creds yes; fi',
    // Grok: kein Status-Befehl – Login-Datei muss existieren und darf nicht nur „{}“ sein (Grok leert sie nach abgelaufenem Login);
    // geprüft werden nur die ersten Zeichen, ausgegeben wird nichts davon
    'if p=$(command -v grok 2>/dev/null); then e grok path "$p"; e grok version "$(q 10 grok --version | head -n 1)"; ga="${GROK_HOME:-$HOME/.grok}/auth.json"; [ -s "$ga" ] && [ "$(tr -d " \\t\\r\\n" < "$ga" | head -c 3)" != "{}" ] && e grok creds yes; fi',
    'exit 0'
  ].join('\n')
}

function version(s: string | undefined): string | null {
  const m = (s ?? '').match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)
  return m ? m[0] : null
}

/** Ausgabe des Skripts auswerten. now für Tests. */
export function parseRemoteHarnesses(out: string, now = Date.now()): RemoteHarnessStatus[] {
  const kv = new Map<Hid, Record<string, string>>()
  for (const line of out.split('\n')) {
    const [tag, id, key, ...rest] = line.split('\t')
    if (tag !== 'H' || !ORDER.some((o) => o.id === id) || !key) continue
    const m = kv.get(id as Hid) ?? {}
    m[key] = rest.join('\t').trim()
    kv.set(id as Hid, m)
  }
  return ORDER.map(({ id, bin }) => {
    const m = kv.get(id)
    if (!m?.path) return { harness: id, installed: false, path: null, version: null, loggedIn: false, detail: t('{bin} is not installed on the target', { bin }) }
    const st: RemoteHarnessStatus = { harness: id, installed: true, path: m.path, version: version(m.version), loggedIn: null, detail: null }
    if (id === 'claude-code') {
      try {
        const j = JSON.parse(m.auth || 'null')
        if (j && typeof j.loggedIn === 'boolean') st.loggedIn = j.loggedIn
      } catch {
        /* unbekannt */
      }
      if (st.loggedIn === false) st.detail = t('Not signed in on the target – start `claude` in a terminal there and sign in')
      else if (st.loggedIn === null) st.detail = t('Cannot check the sign-in on the target')
    } else if (id === 'codex') {
      const [code, ...txt] = (m.login ?? '').split(':')
      const said = txt.join(':')
      if (code === '0' && /logged in/i.test(said) && !/not logged in/i.test(said)) st.loggedIn = true
      else if (m.login !== undefined) st.loggedIn = false
      if (st.loggedIn === false) st.detail = t('Not signed in on the target – run `codex login` in a terminal there')
      else if (st.loggedIn && m.mode === 'chatgpt' && m.refreshed) {
        const at = Date.parse(m.refreshed)
        const days = Number.isFinite(at) ? Math.floor((now - at) / 86_400_000) : null
        if (days !== null && days > CODEX_STALE_DAYS) {
          st.loggedIn = false
          st.detail = t('Sign-in probably expired (last renewed {days} days ago; `codex login status` still reports signed in) – run `codex login` on the target', { days })
        }
      }
    } else if (m.creds === 'yes') st.loggedIn = true
    else st.detail = t('Cannot check the sign-in on the target (no login file found, maybe an API key)')
    return st
  })
}

/** Harness-Status am SSH-Ziel abfragen. null = Ziel nicht erreichbar. */
export async function probeRemoteHarnesses(t: RemoteTarget): Promise<RemoteHarnessStatus[] | null> {
  // Test-Instanz ohne Ersatz-Harness: gar nicht erst am Ziel nachsehen
  const fake = testHarnessBinary('claude')
  if (fake === null) return null
  const r = await runRemoteScript(t, remoteHarnessScript(fake ? dirname(fake) : null), { timeoutMs: 60000 })
  if (!r || r.code !== 0) return null
  return parseRemoteHarnesses(r.stdout)
}

/** Zuletzt gespeicherter Harness-Status eines Projekts an seinem (entfernten) Ort; null = nie geprüft/lokal. */
export function savedRemoteHarnesses(projectId: string | null | undefined, location: string | null | undefined): RemoteHarnessStatus[] | null {
  if (!projectId || !location || !location.startsWith('ssh:')) return null
  try {
    const row = getRepo().db.prepare('SELECT result_json FROM location_checks WHERE project_id = ? AND location = ?').get(projectId, location) as { result_json: string } | undefined
    const j = row ? JSON.parse(row.result_json) : null
    return Array.isArray(j?.harnesses) ? (j.harnesses as RemoteHarnessStatus[]) : null
  } catch {
    return null
  }
}

/**
 * Lauf am Ziel ist an einem abgelaufenen Login gescheitert: im gespeicherten Prüfergebnis vermerken, damit das Routing
 * die Harness dort nicht mehr wählt (bis zur nächsten Prüfung).
 */
export function noteRemoteLoginFailure(projectId: string, location: string, harness: Hid, detail: string): void {
  if (!location.startsWith('ssh:')) return
  try {
    const db = getRepo().db
    const row = db.prepare('SELECT result_json FROM location_checks WHERE project_id = ? AND location = ?').get(projectId, location) as { result_json: string } | undefined
    if (!row) return
    const j = JSON.parse(row.result_json)
    if (!Array.isArray(j.harnesses)) return
    j.harnesses = (j.harnesses as RemoteHarnessStatus[]).map((h) => (h.harness === harness ? { ...h, loggedIn: false, detail } : h))
    db.prepare('UPDATE location_checks SET result_json = ? WHERE project_id = ? AND location = ?').run(JSON.stringify(j), projectId, location)
  } catch (err) {
    console.error('[locations] login failure not recorded:', err)
  }
}
