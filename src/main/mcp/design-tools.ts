// Design-Werkzeuge (mehrseitige Artefakte mit Boards) – dieselben für Threads jeder Harness und den Koordinator.
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { CoordinatorToolDef } from '../coordinator/tools'
import { MCP_TOOL_NAMES } from './endpoint'
import { changeDesignForTool, createDesignForTool, designCommentsForTool, linkHint, readDesignForTool, replyDesignCommentForTool, resolveDesignCommentForTool, ToolError } from './tools'
import { readDesign } from '../hub/design'
import { artifactLink } from '@shared/artifact-links'

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
async function run(fn: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    if (!(err instanceof ToolError)) console.error('[mcp] Design-Werkzeugfehler:', err)
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

function def<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S, handler: (a: z.infer<z.ZodObject<S>>) => CallToolResult | Promise<CallToolResult>): CoordinatorToolDef {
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
      {
        title: z.string().min(1),
        boards: z.array(boardIn).min(1),
        mode: z.enum(['canvas', 'slides']).optional().describe('slides für Folien (eins nach dem anderen, präsentierbar); Standard canvas: Boards einer Gruppe nebeneinander auf einer Leinwand')
      },
      (a) => {
        const art = createDesignForTool(scope, a)
        const boards = readDesign(art.id).manifest.boards
        const boardLinks = boards.map((b) => `${b.name}: ${artifactLink(art.id, b.id)}`).join('\n')
        return text(`Design angelegt: ${art.title} (${art.id}). Boards: design_read mit artifact_id. ${linkHint(art)}\nEinzelne Boards kannst du genauso verlinken:\n${boardLinks}`)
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
      'Ersetzt das HTML eines Boards (vollständiges neues Dokument) und speichert das Design als neue Version. Andere Boards bleiben unverändert. Für Korrekturen am selben Entwurf – will der Nutzer eine Alternative, lege sie mit design_add_board als Variante daneben an, statt das Board zu überschreiben.',
      { artifact_id: z.string().min(1), board_id: z.string().min(1), html: z.string().min(1), note: z.string().optional().describe('Kurz: was sich geändert hat') },
      (a) => text(changeDesignForTool(scope, a.artifact_id, { setHtml: [{ id: a.board_id, html: a.html }] }, a.note).text)
    ),
    def(
      MCP_TOOL_NAMES.designAddBoard,
      'Fügt einem Design ein neues Board hinzu (neue Version). after: Board-ID, hinter der es eingefügt wird. Auch für Varianten: verlangt der Nutzer einen anderen Entwurf, bleibt das Alte stehen und der neue kommt als eigenes Board daneben (Name z. B. „Startseite – Variante 2: dunkel“, gleiche Gruppe).',
      { artifact_id: z.string().min(1), ...boardIn.shape, after: z.string().optional(), note: z.string().optional() },
      (a) => {
        const { artifact_id, note, ...board } = a
        return text(changeDesignForTool(scope, artifact_id, { add: [board] }, note ?? `Board „${board.name}“ hinzugefügt`).text)
      }
    ),
    def(
      MCP_TOOL_NAMES.designUpdate,
      'Ändert die Struktur eines Designs (neue Version): Boards umbenennen, gruppieren, Größe, Lage auf der Leinwand, Reihenfolge, duplizieren, entfernen, Titel, Notizen/Überschriften, Darstellung (canvas/slides; nur die Darstellung allein ist eine Ansichts-Einstellung ohne neue Version). Inhalte mit design_set_board.',
      {
        artifact_id: z.string().min(1),
        title: z.string().optional(),
        boards: z
          .array(
            z.object({
              id: z.string().min(1),
              name: z.string().optional(),
              group: z.string().nullable().optional().describe('null = ohne Gruppe'),
              ...size,
              x: z.number().optional().describe('Lage auf der Leinwand der Gruppe (nur zusammen mit y)'),
              y: z.number().optional(),
              fill: z.boolean().optional().describe('Abspielen: füllt das Fenster (responsive Webseiten)'),
              interactive: z.boolean().optional().describe('Abspielen: Prototyp – klickbar, Links auf boards/<id>.html springen zum Board'),
              locked: z.boolean().optional().describe('Gesperrt: in der App nicht verschieb- oder löschbar; gesperrte Boards kannst du nicht ändern, entsperren oder löschen (nur kopieren)'),
              cover: z.boolean().optional().describe('Vorschaubild des Designs (nur ein Board)'),
              cluster: z.string().nullable().optional().describe('Gruppe auf der Leinwand (gleiche Kennung wie bei Notizen = zusammen bewegt; null löst auf)')
            })
          )
          .optional(),
        notes: z
          .array(
            z.object({
              id: z.string().min(1).describe('kurz, a-z0-9-'),
              group: z.string().nullable().describe('Leinwand = Gruppe, null = ohne Gruppe'),
              kind: z.enum(['note', 'heading', 'shape', 'drawing']),
              text: z.string().describe('bei Formen und Zeichnungen ""'),
              x: z.number(),
              y: z.number(),
              width: z.number().optional(),
              height: z.number().optional().describe('Formen und Zeichnungen'),
              shape: z.enum(['rect', 'ellipse', 'arrow']).optional(),
              points: z.array(z.number()).optional().describe('Zeichnung: x0,y0,x1,y1,… relativ zu x/y; Pfeil: Anfang und Spitze'),
              fill: z.string().optional().describe('Form: Füllfarbe #rrggbb (fehlt = durchsichtig)'),
              stroke: z.string().optional().describe('Form oder Zeichnung: Linienfarbe #rrggbb'),
              cluster: z.string().optional().describe('Gruppe auf der Leinwand (gleiche Kennung = zusammen bewegt)')
            })
          )
          .optional()
          .describe('Ersetzt ALLE Notizen, Texte, Formen und Zeichnungen der Leinwände (vorher mit design_read das JSON holen)'),
        mode: z.enum(['canvas', 'slides']).optional(),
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
            { title: a.title, update: a.boards, order: a.order, duplicate: a.duplicate, remove: a.remove, notes: a.notes, mode: a.mode },
            a.note ?? 'Struktur geändert'
          ).text
        )
    ),
    def(
      MCP_TOOL_NAMES.designComments,
      'Listet die Kommentare zu einem Design: je Kommentar id, Board, Stelle (x/y in px im Board), Element (Hinweis) und Text. Standard: nur offene.',
      { artifact_id: z.string().min(1), all: z.boolean().optional().describe('auch erledigte zeigen') },
      (a) => text(designCommentsForTool(scope.projectId, a.artifact_id, !!a.all))
    ),
    def(
      MCP_TOOL_NAMES.designResolveComment,
      'Markiert einen Kommentar als erledigt, nachdem du ihn umgesetzt hast (die Änderung selbst mit design_set_board usw.). note: kurz, was du geändert hast – der Nutzer sieht es am Kommentar.',
      { artifact_id: z.string().min(1), comment_id: z.string().min(1), note: z.string().min(1) },
      (a) => text(resolveDesignCommentForTool(scope.projectId, a.artifact_id, a.comment_id, a.note))
    ),
    def(
      MCP_TOOL_NAMES.designReplyComment,
      'Antwortet im Faden eines Kommentars (Rückfrage, Zwischenstand, Begründung). Der Nutzer sieht die Antwort am Pin. Zum Abschließen design_resolve_comment.',
      { artifact_id: z.string().min(1), comment_id: z.string().min(1), text: z.string().min(1) },
      async (a) => text(await replyDesignCommentForTool(scope.projectId, a.artifact_id, a.comment_id, a.text))
    )
  ]
}
