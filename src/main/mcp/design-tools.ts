// Design-Werkzeuge (mehrseitige Artefakte mit Boards) – dieselben für Threads jeder Harness und den Koordinator.
import { PRODUCT_NAME } from '@shared/brand'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { CoordinatorToolDef } from '../coordinator/tools'
import { MCP_TOOL_NAMES } from './endpoint'
import { artifactOfProject, changeDesignForTool, createDesignForTool, designCommentsForTool, linkHint, readDesignForTool, replyDesignCommentForTool, resolveDesignCommentForTool, ToolError } from './tools'
import { readDesign } from '../hub/design'
import { applyWhiteboardOps, whiteboardReadText, WhiteboardError, type WhiteboardOps } from '@shared/whiteboard-ops'
import { NOTE_COLORS } from '@shared/api/hub'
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

// Whiteboard: Elemente wie die Harness sie angibt (Lage optional, dann automatisch)
const colorIn = z.enum(NOTE_COLORS as unknown as [string, ...string[]])
const itemIn = z.object({
  id: z.string().optional().describe('Eigene kurze ID (a-z, 0-9, -), nötig wenn Verbinder oder Kinder darauf zeigen; sonst automatisch'),
  kind: z.enum(['note', 'heading', 'frame', 'shape', 'connector']).describe('note = Notizzettel, heading = große Überschrift, frame = Bereich mit Überschrift, der andere Elemente enthält, shape = Rechteck/Ellipse mit Text, connector = Pfeil von from nach to'),
  text: z.string().optional().describe('Text der Notiz, Überschrift des Bereichs bzw. Beschriftung des Verbinders'),
  color: colorIn.optional().describe('Notiz oder Bereich: Farbe aus der festen Palette'),
  frame: z.string().optional().describe('ID des Bereichs, in den das Element kommt (Bereich in derselben Liste oder vorhanden)'),
  from: z.string().optional().describe('Verbinder: ID des Startelements'),
  to: z.string().optional().describe('Verbinder: ID des Zielelements'),
  shape: z.enum(['rect', 'ellipse']).optional(),
  x: z.number().optional().describe(`Nur wenn die Lage wichtig ist – sonst weglassen, dann ordnet ${PRODUCT_NAME} an`),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional()
})
const layoutIn = z.enum(['grid', 'columns', 'row', 'tree']).describe('grid = Raster, columns = Spalten, row = Reihe, tree = Baum über die Verbinder (Wurzel oben)')
const WHITEBOARD_RULE =
  `${PRODUCT_NAME} stellt Zoomen, Verschieben, Suchen (⌘F) und Bearbeiten selbst bereit: keine eigene Zoom-, Such- oder Werkzeugleiste, keine Legende zur Bedienung und kein HTML – nur Inhalte als Elemente.`

function whiteboardCall<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof WhiteboardError) throw new ToolError(e.message)
    throw e
  }
}

const size = { width: z.number().int().optional().describe('Breite in px (Standard 1440)'), height: z.number().int().optional().describe('Höhe in px (Standard 1024)') }
const boardIn = z.object({
  name: z.string().min(1).describe('z. B. „Startseite“, „Login“'),
  group: z.string().optional().describe('Optionale Gruppe/Thema, z. B. „Onboarding“'),
  html: z.string().min(1).describe(`Vollständiges, eigenständiges HTML-Dokument dieses Boards. Boards haben keinen Zugriff auf den Arbeitsordner: lokale CSS-, Skript- und Bilddateien (<link>, <script src>, <img>, url()) bettet ${PRODUCT_NAME} beim Speichern ein; SVG-Symbole immer mit width/height.`),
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
    ),
    def(
      MCP_TOOL_NAMES.whiteboardCreate,
      `Legt ein NEUES Whiteboard auf der Leinwand von ${PRODUCT_NAME} an: Notizzettel (mit Farbe), Überschriften, Bereiche mit Überschrift, Formen und Verbinder (Pfeile mit Beschriftung zwischen Elementen). Für Brainstorming, Übersichten, Abläufe, Mindmaps. ${WHITEBOARD_RULE} Lage weglassen: Kinder eines Bereichs (frame = seine ID) werden darin angeordnet, Bereiche nebeneinander, freie Elemente nach layout.`,
      {
        title: z.string().min(1),
        items: z.array(itemIn).min(1).describe('Alle Elemente; Bereiche zuerst nennen, Verbinder nach den Elementen, die sie verbinden'),
        layout: layoutIn.optional(),
        columns: z.number().int().positive().max(12).optional()
      },
      (a) => {
        const { notes } = whiteboardCall(() => applyWhiteboardOps([], { add: a.items as WhiteboardOps['add'], layout: a.layout, columns: a.columns }))
        const art = createDesignForTool(scope, { title: a.title, boards: [], mode: 'whiteboard', notes })
        return text(`Whiteboard angelegt: ${art.title} (${art.id}) mit ${notes.length} Elementen. Lesen mit whiteboard_read, ändern mit whiteboard_edit. ${linkHint(art)}`)
      }
    ),
    def(
      MCP_TOOL_NAMES.whiteboardRead,
      'Liest ein Whiteboard als Liste: Bereiche mit ihrem Inhalt, freie Elemente, Verbinder – je mit ID, Art, Farbe, Text, Lage und Größe.',
      { artifact_id: z.string().min(1), version: z.number().int().positive().optional() },
      (a) => {
        artifactOfProject(scope.projectId, a.artifact_id)
        const v = readDesign(a.artifact_id, a.version)
        if (v.manifest.mode !== 'whiteboard') throw new ToolError('Das ist kein Whiteboard – für Designs design_read')
        return text(whiteboardReadText(v.title, v.artifactId, v.version, v.manifest.notes ?? []))
      }
    ),
    def(
      MCP_TOOL_NAMES.whiteboardEdit,
      `Ändert ein Whiteboard (neue Version): add (neue Elemente wie bei whiteboard_create), update (nur genannte Felder; frame verschiebt in einen Bereich, null heraus; ein verschobener Bereich nimmt seinen Inhalt mit), remove (IDs; Verbinder daran fallen mit weg), arrange (vorhandene Elemente eines Bereichs oder genannte IDs neu anordnen). ${WHITEBOARD_RULE} Vorher whiteboard_read für die IDs.`,
      {
        artifact_id: z.string().min(1),
        add: z.array(itemIn).optional(),
        update: z
          .array(itemIn.partial().extend({ id: z.string().min(1), frame: z.string().nullable().optional() }).omit({ kind: true }))
          .optional(),
        remove: z.array(z.string()).optional(),
        layout: layoutIn.optional().describe('Anordnung der neuen Elemente ohne Lage'),
        columns: z.number().int().positive().max(12).optional(),
        arrange: z.object({ frame: z.string().optional(), ids: z.array(z.string()).optional(), layout: layoutIn, columns: z.number().int().positive().max(12).optional() }).optional(),
        title: z.string().optional(),
        note: z.string().optional().describe('Kurz: was sich geändert hat')
      },
      (a) => {
        artifactOfProject(scope.projectId, a.artifact_id)
        const v = readDesign(a.artifact_id)
        if (v.manifest.mode !== 'whiteboard') throw new ToolError('Das ist kein Whiteboard – für Designs design_update')
        const { notes, added } = whiteboardCall(() =>
          applyWhiteboardOps(v.manifest.notes ?? [], { add: a.add as WhiteboardOps['add'], update: a.update as WhiteboardOps['update'], remove: a.remove, layout: a.layout, columns: a.columns, arrange: a.arrange })
        )
        const r = changeDesignForTool(scope, a.artifact_id, { notes, title: a.title }, a.note ?? 'Whiteboard geändert')
        return text(`${r.text}${added.length ? ` Neue Elemente: ${added.join(', ')}.` : ''}`)
      }
    )
  ]
}
