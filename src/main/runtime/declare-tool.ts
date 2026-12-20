// Werkzeug artifact_declare (Thread und Koordinator): macht eine HTML-Seite zur Live-Seite. Die Beschreibung ist
// zugleich die Kurz-Anleitung für Harnesses – sie sehen sie in der Werkzeugliste.
import { z } from 'zod'
import { PRODUCT_NAME } from '@shared/brand'
import { declareArtifactForTool, linkHint } from '../mcp/tools'

export const ARTIFACT_DECLARE_DESCRIPTION = [
  'Macht eine HTML-Seite (Artefakt) zur Live-Seite: speichert eine neue Version mit Manifest, das erklärt, welche Connectors (MCP-Server des Nutzers) und welche LESENDEN Werkzeuge die Seite aufrufen darf. Der Nutzer stimmt beim ersten Aufruf zu; jeder im Team nutzt dabei seine eigenen Connectors.',
  'So baust du die Seite: `const mcp = await window.alraune.use("mcp")` – ist das null (keine Verbindung, z. B. Vorschaubild), zeige einen ruhigen Hinweis statt Daten.',
  'Lesen: `await mcp.callTool(server, tool, input)` → { content, structuredContent?, isError? }; Daten aus structuredContent oder JSON.parse(content[0].text).',
  'Laufend: `const stop = mcp.watchTool(server, tool, input, (result, meta) => …, { refetchInterval: 60000 })` (mind. 10 s; meta.stale = zuletzt gespeicherter Stand, meta.error bei Fehler).',
  `Fehler werfen ein Error mit code: consent_denied, server_not_connected (Connector fehlt – Hinweis „In ${PRODUCT_NAME} verbinden“), write_not_allowed, blocked, rate_limited (30/min), too_large (256 KB), timeout (15 s).`,
  'Daten nur mit textContent/createElement einsetzen, nie mit innerHTML. Keine fetch-Aufrufe und keine externen Skripte: die Seite hat keinen Netzzugang.',
  'Stufe 1: nur Werkzeuge mit readOnlyHint; schreibende gehören in write und bleiben gesperrt. artifact_update behält das Manifest; remove: true entfernt es.'
].join(' ')

const serverSchema = z.object({
  server: z.string().describe(`Name des Connectors in ${PRODUCT_NAME}, z. B. "linear"`),
  match: z.string().optional().describe('Ersatz über den Host der Connector-Adresse, z. B. "*.atlassian.net"'),
  tools: z.array(z.string()).describe('Lesende Werkzeuge, die die Seite aufruft'),
  write: z.array(z.string()).optional().describe('Schreibende Werkzeuge (angekündigt, in Stufe 1 gesperrt)')
})

export const artifactDeclareSchema = {
  artifact_id: z.string().min(1),
  capabilities: z.object({ mcp: z.object({ servers: z.array(serverSchema) }) }).optional().describe('Fähigkeiten; Pflicht, außer bei remove'),
  html: z.string().optional().describe('Vollständiges HTML der neuen Version; ohne bleibt der aktuelle Inhalt'),
  note: z.string().optional(),
  remove: z.boolean().optional().describe('Fähigkeiten entfernen (neue Version ohne Manifest)')
}

export function runArtifactDeclare(
  scope: { projectId: string; threadId: string | null },
  a: { artifact_id: string; capabilities?: unknown; html?: string; note?: string; remove?: boolean }
): string {
  const { artifact, summary } = declareArtifactForTool(scope, a.artifact_id, a)
  return `Gespeichert: ${artifact.title} (${artifact.id}) ist jetzt Version ${artifact.version} – ${summary}. Der Nutzer stimmt beim Öffnen zu. ${linkHint(artifact)}`
}
