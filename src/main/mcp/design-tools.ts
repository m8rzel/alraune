// Design-Werkzeuge (mehrseitige Artefakte mit Boards) – dieselben für Threads jeder Harness und den Koordinator.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { CoordinatorToolDef } from '../coordinator/tools'
import { MCP_TOOL_NAMES } from './endpoint'
import { changeDesignForTool, createDesignForTool, readDesignForTool, ToolError } from './tools'

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
async function run(fn: () => CallToolResult): Promise<CallToolResult> {
  try {
    return fn()
  } catch (err) {
    if (!(err instanceof ToolError)) console.error('[mcp] Design-Werkzeugfehler:', err)
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

function def<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S, handler: (a: z.infer<z.ZodObject<S>>) => CallToolResult): CoordinatorToolDef {
  return { name, description, inputSchema, handler: (async (a: z.infer<z.ZodObject<S>>) => run(() => handler(a))) as CoordinatorToolDef['handler'] }
}

const size = { width: z.number().int().optional().describe('Breite in px (Standard 1440)'), height: z.number().int().optional().describe('Höhe in px (Standard 1024)') }
const boardIn = z.object({
  name: z.string().min(1).describe('z. B. „Startseite“, „Login“'),
  group: z.string().optional().describe('Optionale Gruppe/Thema, z. B. „Onboarding“'),
  html: z.string().min(1).describe('Vollständiges HTML-Dokument dieses Boards'),
  ...size
})

export function designToolDefs(scope: { projectId: string; threadId: string | null }): CoordinatorToolDef[] {
  return [
    def(
      MCP_TOOL_NAMES.designCreate,
      'Legt ein NEUES Design mit mehreren Seiten (Boards) an – z. B. ein App-Design mit Startseite, Login und Unterseiten oder Slides zu einem Thema. Jedes Board ist ein eigenständiges HTML-Dokument; Gruppen ordnen sie. Für eine einzelne Seite artifact_publish.',
      { title: z.string().min(1), boards: z.array(boardIn).min(1) },
      (a) => {
        const art = createDesignForTool(scope, a)
        return text(`Design angelegt: ${art.title} (${art.id}). Boards: design_read mit artifact_id.`)
      }
    ),
    def(
      MCP_TOOL_NAMES.designRead,
      'Liest ein Design: ohne board_id die Liste der Boards (id, Name, Gruppe, Größe), mit board_id das HTML dieses Boards.',
      { artifact_id: z.string().min(1), board_id: z.string().optional(), version: z.number().int().positive().optional() },
      (a) => text(readDesignForTool(scope.projectId, a.artifact_id, a.board_id, a.version))
    ),
    def(
      MCP_TOOL_NAMES.designSetBoard,
      'Ersetzt das HTML eines Boards (vollständiges neues Dokument) und speichert das Design als neue Version. Andere Boards bleiben unverändert.',
      { artifact_id: z.string().min(1), board_id: z.string().min(1), html: z.string().min(1), note: z.string().optional().describe('Kurz: was sich geändert hat') },
      (a) => text(changeDesignForTool(scope, a.artifact_id, { setHtml: [{ id: a.board_id, html: a.html }] }, a.note).text)
    ),
    def(
      MCP_TOOL_NAMES.designAddBoard,
      'Fügt einem Design ein neues Board hinzu (neue Version). after: Board-ID, hinter der es eingefügt wird.',
      { artifact_id: z.string().min(1), ...boardIn.shape, after: z.string().optional(), note: z.string().optional() },
      (a) => {
        const { artifact_id, note, ...board } = a
        return text(changeDesignForTool(scope, artifact_id, { add: [board] }, note ?? `Board „${board.name}“ hinzugefügt`).text)
      }
    ),
    def(
      MCP_TOOL_NAMES.designUpdate,
      'Ändert die Struktur eines Designs (neue Version): Boards umbenennen, gruppieren, Größe, Reihenfolge, duplizieren, entfernen, Titel. Inhalte mit design_set_board.',
      {
        artifact_id: z.string().min(1),
        title: z.string().optional(),
        boards: z
          .array(z.object({ id: z.string().min(1), name: z.string().optional(), group: z.string().nullable().optional().describe('null = ohne Gruppe'), ...size }))
          .optional(),
        order: z.array(z.string()).optional().describe('Board-IDs in neuer Reihenfolge (fehlende folgen dahinter)'),
        duplicate: z.array(z.object({ id: z.string().min(1), name: z.string().optional() })).optional(),
        remove: z.array(z.string()).optional(),
        note: z.string().optional()
      },
      (a) =>
        text(
          changeDesignForTool(
            scope,
            a.artifact_id,
            { title: a.title, update: a.boards, order: a.order, duplicate: a.duplicate, remove: a.remove },
            a.note ?? 'Struktur geändert'
          ).text
        )
    )
  ]
}
