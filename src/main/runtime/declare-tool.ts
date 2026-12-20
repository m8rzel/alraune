// Werkzeug artifact_declare (Thread und Koordinator): macht eine HTML-Seite zur Live-Seite. Die Beschreibung ist
// zugleich die Kurz-Anleitung für Harnesses – sie sehen sie in der Werkzeugliste.
import { z } from 'zod'
import { PRODUCT_NAME } from '@shared/brand'
import { declareArtifactForTool, linkHint } from '../mcp/tools'

export const ARTIFACT_DECLARE_DESCRIPTION = [
  'Macht eine HTML-Seite (Artefakt) zur Live-Seite: speichert eine neue Version mit Manifest, das erklärt, welche Connectors (MCP-Server des Nutzers) und welche Werkzeuge die Seite aufrufen darf (tools: lesend, write: ändernd). Der Nutzer stimmt beim ersten Aufruf zu; jeder im Team nutzt dabei seine eigenen Connectors.',
  'So baust du die Seite: `const mcp = await window.alraune.use("mcp")` – ist das null (keine Verbindung, z. B. Vorschaubild), zeige einen ruhigen Hinweis statt Daten.',
  'Lesen: `await mcp.callTool(server, tool, input)` → { content, structuredContent?, isError? }; Daten aus structuredContent oder JSON.parse(content[0].text).',
  'Laufend: `const stop = mcp.watchTool(server, tool, input, (result, meta) => …, { refetchInterval: 60000 })` (mind. 10 s; meta.stale = zuletzt gespeicherter Stand, meta.error bei Fehler).',
  `Fehler werfen ein Error mit code: consent_denied (auch: Änderung nicht bestätigt), server_not_connected (Connector fehlt – Hinweis „In ${PRODUCT_NAME} verbinden“), write_not_allowed (Werkzeug unter tools, aber nicht als lesend gekennzeichnet), blocked, rate_limited (30/min), too_large (256 KB), timeout (15 s).`,
  'Daten nur mit textContent/createElement einsetzen, nie mit innerHTML. Keine eigenen fetch-Aufrufe und keine externen Skripte: Netz nur über use("fetch") mit erklärten Adressen (capabilities.fetch).',
  'Ändernde Werkzeuge (und alle ohne readOnlyHint) gehören in write: der Nutzer erlaubt sie einzeln und bestätigt jeden Aufruf mit Vorschau der Eingabe – sparsam einsetzen, Eingaben klar benennen. artifact_update behält das Manifest; remove: true entfernt es.',
  'Speicher (capabilities.store, ohne Zustimmungsdialog): `const db = await window.alraune.use("store")`; `db.collection("aufgaben").add({…})`, `.doc(id).get()/set(data, {merge})/update(data)/delete()`, `.where(feld, "==", wert).orderBy(feld, "desc").limit(50).get()` (Operatoren ==, !=, <, <=, >, >=, in, array-contains), `onSnapshot(cb)` an Sammlung oder Dokument (meldet auch Änderungen anderer Geräte), `db.user.id()`. Ergebnis je Eintrag { id, path, data, owner, updatedAt }. Pfade: sammlung/id[/sammlung/id], Teile aus Buchstaben, Ziffern, - und _.',
  'Regeln je Sammlung: rules: { "aufgaben": { read: "view", write: "interact" }, "raeume/*/nachrichten": { read: "view", write: "owner" }, "*": {…} } – view = alle, die die Seite sehen; interact = alle, die sie bearbeiten dürfen (nicht „Nur kommentieren“); admin = Projekt-Besitzer/Admins; owner = wer den Eintrag angelegt hat. Standard: read view, write interact. Grenzen: 64 KB je Eintrag, 5 MB und 10 000 Einträge je Seite, 120 Änderungen pro Minute; Fehler code forbidden, too_large, rate_limited. Die Sammlung users ist reserviert: users/<db.user.id()>/… sind private Daten nur dieser Person (bleiben auf ihrem Gerät, Regeln gelten dort nicht) – gemeinsame Profile also anders benennen, z. B. profile/<id>.',
  'Dateien (capabilities.downloads: true): `const dl = await window.alraune.use("downloads"); await dl.save("export.csv", text)` → { saved } – öffnet immer den Speichern-Dialog; Inhalt als Text, Uint8Array oder Blob, höchstens 25 MB, 10 pro Minute; Endungen txt, csv, tsv, json, md, xml, ics, vcf, pdf, png, jpg, jpeg, gif, webp, xlsx, docx, pptx.',
  'Raum (capabilities.room: {} oder { topics: { "chef": "admin" } }): Anwesenheit und kurze Ereignisse zwischen allen, die die Seite gerade offen haben (andere Fenster, eigene Geräte, Team) – nichts wird gespeichert. `const room = await window.alraune.use("room")`; `room.emit(event, data)` (höchstens 16 KB, 20/s), `room.on(event, (data, from) => …)` → stop, `room.presence({ cursor })` (eigener Zustand, Teil-Update, undefined löscht), `room.onPeers(peers => …)` mit { id, user, you, state }, `room.join("gruppe-1")` für einen eigenen Raum. Ereignisse senden alle mit Bearbeitungsrecht; Themen unter topics mit "admin" nur Besitzer/Admins; wer nur ansieht, sendet nur presence.',
  'Antworten (capabilities.ask: {}): kurze Text-Antworten über Claude Code des jeweiligen Betrachters, ohne Werkzeuge und ohne Gedächtnis, nach Zustimmung. `const ask = await window.alraune.use("ask")` (null, wenn nicht verfügbar); `const { text, truncated } = await ask("Fasse zusammen: …", { onText: ({ text }) => …, signal, system })`, auch mit Verlauf [{ role: "user"|"assistant", content }] (endet auf user); `ask.json(prompt)` liefert geparstes JSON; Fehler code not_granted, rate_limited (6/min, 60/Tag), too_large (32 000 Zeichen), cancelled, timeout (120 s), invalid_json.',
  'Netz (capabilities.fetch: { allow: ["https://api.example.com/v1/", { url: "https://api.github.com/", methods: ["GET","POST"], secrets: ["GITHUB_TOKEN"] }] }): `const net = await window.alraune.use("fetch")`; `const r = await net.fetch(url, { method, headers, body })` → { ok, status, headers.get(), text(), json(), arrayBuffer(), redacted }. Nur https-Adressen aus der Liste (Host + Pfadpräfix, Weiterleitungen nur innerhalb), keine internen Adressen. Zugangsdaten nie in die Seite schreiben: `headers: { Authorization: "Bearer {{secret:GITHUB_TOKEN}}" }` – den Wert trägt die Person unter Einstellungen › Live-Seiten ein (nur für bestimmte Hosts), die App setzt ihn ein und schwärzt ihn in Antworten; Platzhalter nur in Headern und body, nie in der Adresse. Zustimmung je Host; Methoden außer GET/HEAD werden bei jedem Aufruf bestätigt, sofern die Person Änderungen dieser Seite nicht ohne Nachfrage erlaubt hat. Grenzen wie mcp (30/min, 256 KB, 15 s); Fehler code not_declared, consent_denied, secret_missing, blocked, write_not_allowed.',
  'Seiten aus Claude: `window.claude.use("db"|"room"|"sample"|"user"|"mcp"|"downloads")` funktioniert ebenfalls (db = store mit snap.exists/snap.data(), privat unter data/users/<id>; sample = ask). Statt capabilities kann claude_capabilities das Claude-Manifest übernehmen ({ db: { rules }, room, sample, mcp, downloads }); was nicht passt, steht in den Hinweisen der Antwort.'
].join(' ')

const serverSchema = z.object({
  server: z.string().describe(`Name des Connectors in ${PRODUCT_NAME}, z. B. "linear"`),
  match: z.string().optional().describe('Ersatz über den Host der Connector-Adresse, z. B. "*.atlassian.net"'),
  tools: z.array(z.string()).describe('Lesende Werkzeuge, die die Seite aufruft'),
  write: z.array(z.string()).optional().describe('Ändernde Werkzeuge (jeder Aufruf wird bestätigt)')
})

const level = z.enum(['view', 'interact', 'admin', 'owner'])

export const artifactDeclareSchema = {
  artifact_id: z.string().min(1),
  capabilities: z
    .object({
      mcp: z.object({ servers: z.array(serverSchema) }).optional(),
      store: z
        .object({ rules: z.record(z.string(), z.object({ read: level, write: level })).optional().describe('Regeln je Sammlungspfad, IDs als *') })
        .optional()
        .describe('Gemeinsamer Speicher der Seite'),
      downloads: z.boolean().optional().describe('Dateien über den Speichern-Dialog sichern'),
      room: z
        .object({ topics: z.record(z.string(), z.enum(['interact', 'admin'])).optional().describe('Wer ein Ereignis senden darf; Standard interact') })
        .optional()
        .describe('Anwesenheit und Ereignisse zwischen offenen Seiten'),
      ask: z.object({}).optional().describe('Kurze Antworten über Claude Code des Betrachters'),
      fetch: z
        .object({
          allow: z
            .array(
              z.union([
                z.string(),
                z.object({
                  url: z.string().describe('https://host/pfadpräfix'),
                  methods: z.array(z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])).optional().describe('Standard GET; andere werden je Aufruf bestätigt'),
                  secrets: z.array(z.string()).optional().describe('Platzhalter {{secret:NAME}}, die hier eingesetzt werden dürfen')
                })
              ])
            )
            .describe('Erlaubte Adressen, höchstens 20')
        })
        .optional()
        .describe('Netzzugang über die App, nur diese Adressen')
    })
    .optional()
    .describe('Fähigkeiten (mindestens eine); Pflicht, außer bei remove oder claude_capabilities'),
  claude_capabilities: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Manifest einer Claude-Seite ({ db, room, sample, mcp, downloads }); wird übernommen, statt capabilities'),
  html: z.string().optional().describe('Vollständiges HTML der neuen Version; ohne bleibt der aktuelle Inhalt'),
  note: z.string().optional(),
  remove: z.boolean().optional().describe('Fähigkeiten entfernen (neue Version ohne Manifest)')
}

export function runArtifactDeclare(
  scope: { projectId: string; threadId: string | null },
  a: { artifact_id: string; capabilities?: unknown; claude_capabilities?: unknown; html?: string; note?: string; remove?: boolean }
): string {
  const { artifact, summary } = declareArtifactForTool(scope, a.artifact_id, a)
  return `Gespeichert: ${artifact.title} (${artifact.id}) ist jetzt Version ${artifact.version} – ${summary}. Der Nutzer stimmt beim Öffnen zu. ${linkHint(artifact)}`
}
