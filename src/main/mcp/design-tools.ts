// Design tools (multi-page artifacts with boards) – the same for threads of every harness and the coordinator.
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
import { t } from '@shared/i18n'

const text = (s: string): CallToolResult => ({ content: [{ type: 'text', text: s }] })
async function run(fn: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    if (!(err instanceof ToolError)) console.error('[mcp] Design tool error:', err)
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

function def<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S, handler: (a: z.infer<z.ZodObject<S>>) => CallToolResult | Promise<CallToolResult>): CoordinatorToolDef {
  return { name, description, inputSchema, handler: (async (a: z.infer<z.ZodObject<S>>) => run(() => handler(a))) as CoordinatorToolDef['handler'] }
}

// Whiteboard: elements as the harness specifies them (position optional, otherwise automatic)
const colorIn = z.enum(NOTE_COLORS as unknown as [string, ...string[]])
const itemIn = z.object({
  id: z.string().optional().describe('Your own short ID (a-z, 0-9, -), needed when connectors or children point to it; otherwise automatic'),
  kind: z.enum(['note', 'heading', 'frame', 'shape', 'connector']).describe('note = sticky note, heading = large heading, frame = titled area that contains other elements, shape = rectangle/ellipse with text, connector = arrow from from to to'),
  text: z.string().optional().describe('Text of the note, heading of the frame, or label of the connector'),
  color: colorIn.optional().describe('Note or frame: color from the fixed palette'),
  frame: z.string().optional().describe('ID of the frame the element goes into (a frame in the same list or an existing one)'),
  from: z.string().optional().describe('Connector: ID of the start element'),
  to: z.string().optional().describe('Connector: ID of the target element'),
  shape: z.enum(['rect', 'ellipse']).optional(),
  x: z.number().optional().describe(`Only when the position matters; otherwise leave it out and ${PRODUCT_NAME} arranges it`),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional()
})
const layoutIn = z.enum(['grid', 'columns', 'row', 'tree']).describe('grid, columns, row, tree = tree along the connectors (root at the top)')
const WHITEBOARD_RULE =
  `${PRODUCT_NAME} provides zooming, panning, search (⌘F) and editing itself: no zoom bar, search bar or toolbar of your own, no usage legend and no HTML. Only content as elements.`

function whiteboardCall<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof WhiteboardError) throw new ToolError(e.message)
    throw e
  }
}

const size = { width: z.number().int().optional().describe('Width in px (default 1440)'), height: z.number().int().optional().describe('Height in px (default 1024)') }
const boardIn = z.object({
  name: z.string().min(1).describe('e.g. "Home", "Login"'),
  group: z.string().optional().describe('Optional group/topic, e.g. "Onboarding"'),
  html: z.string().min(1).describe(`Complete, self-contained HTML document of this board. Boards have no access to the working folder: ${PRODUCT_NAME} embeds local CSS, script and image files (<link>, <script src>, <img>, url()) when saving; always give SVG icons a width/height.`),
  ...size
})

export function designToolDefs(scope: { projectId: string; threadId: string | null }): CoordinatorToolDef[] {
  return [
    def(
      MCP_TOOL_NAMES.designCreate,
      'Creates a NEW design with several pages (boards), e.g. an app design with home, login and subpages, or slides on a topic. Each board is a self-contained HTML document; groups organize them. For a single page, use artifact_publish. Changes, further pages and variants go into the existing design (design_set_board, design_add_board, design_update); if this thread already has a design, the tool refuses until you set new_design: true.',
      {
        title: z.string().min(1),
        boards: z.array(boardIn).min(1),
        mode: z.enum(['canvas', 'slides']).optional().describe('slides for a slide deck (one after the other, presentable); default canvas: boards of a group side by side on a canvas'),
        new_design: z.boolean().optional().describe('Only true if the user explicitly wants an additional, separate design although the thread already has one')
      },
      ({ new_design, ...a }) => {
        const art = createDesignForTool(scope, { ...a, newDesign: new_design })
        const boards = readDesign(art.id).manifest.boards
        const boardLinks = boards.map((b) => `${b.name}: ${artifactLink(art.id, b.id)}`).join('\n')
        return text(`Design created: ${art.title} (${art.id}). Boards: design_read with artifact_id. ${linkHint(art)}\nYou can link individual boards the same way:\n${boardLinks}`)
      }
    ),
    def(
      MCP_TOOL_NAMES.designRead,
      'Reads a design: without board_id the list of boards (id, name, group, size), with board_id the HTML of that board.',
      { artifact_id: z.string().min(1), board_id: z.string().optional(), version: z.number().int().positive().optional() },
      (a) => text(readDesignForTool(scope.projectId, a.artifact_id, a.board_id, a.version))
    ),
    def(
      MCP_TOOL_NAMES.designSetBoard,
      'Replaces the HTML of a board (complete new document) and saves the design as a new version. Other boards stay unchanged. For corrections to the same draft; if the user wants an alternative, add it next to it as a variant with design_add_board instead of overwriting the board.',
      { artifact_id: z.string().min(1), board_id: z.string().min(1), html: z.string().min(1), note: z.string().optional().describe('Briefly: what changed') },
      (a) => text(changeDesignForTool(scope, a.artifact_id, { setHtml: [{ id: a.board_id, html: a.html }] }, a.note).text)
    ),
    def(
      MCP_TOOL_NAMES.designAddBoard,
      'Adds a new board to a design (new version). after: board ID after which it is inserted. Also for variants: if the user asks for a different draft, the old one stays and the new one goes next to it as its own board (name e.g. "Home – variant 2: dark", same group).',
      { artifact_id: z.string().min(1), ...boardIn.shape, after: z.string().optional(), note: z.string().optional() },
      (a) => {
        const { artifact_id, note, ...board } = a
        return text(changeDesignForTool(scope, artifact_id, { add: [board] }, note ?? t('Board “{name}” added', { name: board.name })).text)
      }
    ),
    def(
      MCP_TOOL_NAMES.designUpdate,
      'Changes the structure of a design (new version): rename boards, group them, size, position on the canvas, order, duplicate, remove, title, notes/headings, mode (canvas/slides; changing only the mode is a view setting without a new version). Content with design_set_board.',
      {
        artifact_id: z.string().min(1),
        title: z.string().optional(),
        boards: z
          .array(
            z.object({
              id: z.string().min(1),
              name: z.string().optional(),
              group: z.string().nullable().optional().describe('null = no group'),
              ...size,
              x: z.number().optional().describe('Position on the group\'s canvas (only together with y)'),
              y: z.number().optional(),
              fill: z.boolean().optional().describe('Play: fills the window (responsive web pages)'),
              interactive: z.boolean().optional().describe('Play: prototype, clickable; links to boards/<id>.html jump to that board'),
              locked: z.boolean().optional().describe('Locked: cannot be moved or deleted in the app; you cannot change, unlock or delete locked boards (only copy them)'),
              cover: z.boolean().optional().describe('Thumbnail of the design (only one board)'),
              cluster: z.string().nullable().optional().describe('Cluster on the canvas (same ID as on notes = moved together; null dissolves it)')
            })
          )
          .optional(),
        notes: z
          .array(
            z.object({
              id: z.string().min(1).describe('short, a-z0-9-'),
              group: z.string().nullable().describe('Canvas = group, null = no group'),
              kind: z.enum(['note', 'heading', 'shape', 'drawing']),
              text: z.string().describe('"" for shapes and drawings'),
              x: z.number(),
              y: z.number(),
              width: z.number().optional(),
              height: z.number().optional().describe('Shapes and drawings'),
              shape: z.enum(['rect', 'ellipse', 'arrow']).optional(),
              points: z.array(z.number()).optional().describe('Drawing: x0,y0,x1,y1,… relative to x/y; arrow: start and tip'),
              fill: z.string().optional().describe('Shape: fill color #rrggbb (missing = transparent)'),
              stroke: z.string().optional().describe('Shape or drawing: stroke color #rrggbb'),
              cluster: z.string().optional().describe('Cluster on the canvas (same ID = moved together)')
            })
          )
          .optional()
          .describe('Replaces ALL notes, texts, shapes and drawings on the canvases (get the JSON with design_read first)'),
        mode: z.enum(['canvas', 'slides']).optional(),
        order: z.array(z.string()).optional().describe('Board IDs in the new order (missing ones follow after)'),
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
            a.note ?? t('Structure changed')
          ).text
        )
    ),
    def(
      MCP_TOOL_NAMES.designComments,
      'Lists the comments on a design: per comment id, board, position (x/y in px in the board), element (hint) and text. Default: only open ones.',
      { artifact_id: z.string().min(1), all: z.boolean().optional().describe('also show resolved ones') },
      (a) => text(designCommentsForTool(scope.projectId, a.artifact_id, !!a.all))
    ),
    def(
      MCP_TOOL_NAMES.designResolveComment,
      'Marks a comment as resolved after you have addressed it (make the change itself with design_set_board etc.). note: briefly, what you changed; the user sees it on the comment.',
      { artifact_id: z.string().min(1), comment_id: z.string().min(1), note: z.string().min(1) },
      (a) => text(resolveDesignCommentForTool(scope.projectId, a.artifact_id, a.comment_id, a.note))
    ),
    def(
      MCP_TOOL_NAMES.designReplyComment,
      'Replies in a comment\'s thread (question, progress, reasoning). The user sees the reply at the pin. To close it, use design_resolve_comment.',
      { artifact_id: z.string().min(1), comment_id: z.string().min(1), text: z.string().min(1) },
      async (a) => text(await replyDesignCommentForTool(scope.projectId, a.artifact_id, a.comment_id, a.text))
    ),
    def(
      MCP_TOOL_NAMES.whiteboardCreate,
      `Creates a NEW whiteboard on the ${PRODUCT_NAME} canvas: sticky notes (with color), headings, titled frames, shapes and connectors (labeled arrows between elements). For brainstorming, overviews, flows, mind maps. ${WHITEBOARD_RULE} Leave out positions: children of a frame (frame = its ID) are arranged inside it, frames side by side, free elements by layout.`,
      {
        title: z.string().min(1),
        items: z.array(itemIn).min(1).describe('All elements; list frames first, connectors after the elements they connect'),
        layout: layoutIn.optional(),
        columns: z.number().int().positive().max(12).optional()
      },
      (a) => {
        const { notes } = whiteboardCall(() => applyWhiteboardOps([], { add: a.items as WhiteboardOps['add'], layout: a.layout, columns: a.columns }))
        const art = createDesignForTool(scope, { title: a.title, boards: [], mode: 'whiteboard', notes })
        return text(`Whiteboard created: ${art.title} (${art.id}) with ${notes.length} elements. Read with whiteboard_read, change with whiteboard_edit. ${linkHint(art)}`)
      }
    ),
    def(
      MCP_TOOL_NAMES.whiteboardRead,
      'Reads a whiteboard as a list: frames with their content, free elements, connectors, each with ID, kind, color, text, position and size.',
      { artifact_id: z.string().min(1), version: z.number().int().positive().optional() },
      (a) => {
        artifactOfProject(scope.projectId, a.artifact_id)
        const v = readDesign(a.artifact_id, a.version)
        if (v.manifest.mode !== 'whiteboard') throw new ToolError('This is not a whiteboard. For designs, use design_read')
        return text(whiteboardReadText(v.title, v.artifactId, v.version, v.manifest.notes ?? []))
      }
    ),
    def(
      MCP_TOOL_NAMES.whiteboardEdit,
      `Changes a whiteboard (new version): add (new elements as in whiteboard_create), update (only the given fields; frame moves into a frame, null moves out; a moved frame takes its content along), remove (IDs; connectors attached to them go too), arrange (rearrange existing elements of a frame or the given IDs). ${WHITEBOARD_RULE} Call whiteboard_read first for the IDs.`,
      {
        artifact_id: z.string().min(1),
        add: z.array(itemIn).optional(),
        update: z
          .array(itemIn.partial().extend({ id: z.string().min(1), frame: z.string().nullable().optional() }).omit({ kind: true }))
          .optional(),
        remove: z.array(z.string()).optional(),
        layout: layoutIn.optional().describe('Layout of new elements without a position'),
        columns: z.number().int().positive().max(12).optional(),
        arrange: z.object({ frame: z.string().optional(), ids: z.array(z.string()).optional(), layout: layoutIn, columns: z.number().int().positive().max(12).optional() }).optional(),
        title: z.string().optional(),
        note: z.string().optional().describe('Briefly: what changed')
      },
      (a) => {
        artifactOfProject(scope.projectId, a.artifact_id)
        const v = readDesign(a.artifact_id)
        if (v.manifest.mode !== 'whiteboard') throw new ToolError('This is not a whiteboard. For designs, use design_update')
        const { notes, added } = whiteboardCall(() =>
          applyWhiteboardOps(v.manifest.notes ?? [], { add: a.add as WhiteboardOps['add'], update: a.update as WhiteboardOps['update'], remove: a.remove, layout: a.layout, columns: a.columns, arrange: a.arrange })
        )
        const r = changeDesignForTool(scope, a.artifact_id, { notes, title: a.title }, a.note ?? t('Whiteboard changed'))
        return text(`${r.text}${added.length ? ` New elements: ${added.join(', ')}.` : ''}`)
      }
    )
  ]
}
