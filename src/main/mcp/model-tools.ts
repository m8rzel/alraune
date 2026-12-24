// 3D model tools: build a part from code, look at it, change it. The same for threads of every harness.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { editSource, type ModelInfo } from '@shared/model3d'
import { buildModelPage, modelPicture, type BuiltModel } from '../cad/builder'
import { isModelArtifact, modelInfoOf } from '../cad/models'
import type { CoordinatorToolDef } from '../coordinator/tools'
import { getCtx, getRepo } from '../context'
import { getVersionPath } from '../hub/library'
import { MCP_TOOL_NAMES } from './endpoint'
import { MODEL_BOUNDARY, modelGuide } from './model-guide'
import { artifactOfProject, linkHint, publishModel, refuseSecondModel, saveModelVersion, ToolError } from './tools'

type Scope = { projectId: string; threadId: string | null }

const text = (s: string): CallToolResult => ({ content: [{ type: 'text', text: s }] })
function def<S extends z.ZodRawShape>(name: string, description: string, inputSchema: S, handler: (a: z.infer<z.ZodObject<S>>) => CallToolResult | Promise<CallToolResult>): CoordinatorToolDef {
  const run = async (a: z.infer<z.ZodObject<S>>): Promise<CallToolResult> => {
    try {
      return await handler(a)
    } catch (err) {
      return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
    }
  }
  return { name, description, inputSchema, handler: run as CoordinatorToolDef['handler'] }
}

const n = (x: number, d = 2): string => String(Math.round(x * 10 ** d) / 10 ** d)

/** Numbers of a model for the agent */
export function modelSummary(i: ModelInfo, logs: string[] = []): string {
  return [
    `Size ${i.size.map((x) => n(x)).join(' × ')} mm (X × Y × Z), lowest corner at ${i.min.map((x) => n(x)).join(', ')}; volume ${n(i.volume / 1000, 3)} cm³, surface ${n(i.area / 100)} cm².`,
    ...(i.parts.length > 1 ? i.parts.map((p) => `- ${p.name}: ${p.size.map((x) => n(x)).join(' × ')} mm, ${n(p.volume / 1000, 3)} cm³`) : []),
    ...(i.warnings.length ? ['Warnings:', ...i.warnings.map((w) => `- ${w}`)] : []),
    ...(logs.length ? ['console.log:', ...logs] : [])
  ].join('\n')
}

const sectionIn = z
  .object({ axis: z.enum(['x', 'y', 'z']), at: z.number().optional().describe('Position in mm; default: the middle'), flip: z.boolean().optional() })
  .optional()
  .describe('Cut the model open in the picture, to see cavities and holes')

async function shown(m: BuiltModel, before: string, section?: z.infer<typeof sectionIn>): Promise<CallToolResult> {
  const picture = await modelPicture(m.html, { section })
  const words = `${before}\n${modelSummary(m.info, m.logs)}${picture ? '' : '\nNo picture: this device cannot draw 3D in the background. Judge by the numbers.'}`
  return { content: [{ type: 'text', text: words }, ...(picture ? [{ type: 'image' as const, data: picture, mimeType: 'image/png' }] : [])] }
}

function modelOf(scope: Scope, id: string, version?: number): { title: string; version: number; info: ModelInfo } {
  artifactOfProject(scope.projectId, id)
  const a = getRepo().getArtifact(id)!
  const v = version ?? a.version
  const path = getVersionPath(id, v)
  if (!isModelArtifact(a.kind, path)) throw new ToolError(`"${a.title}" is not a 3D model. Read it with artifact_read.`)
  return { title: a.title, version: v, info: modelInfoOf(join(getCtx().dataDir, 'artifacts', path)) }
}

const source = z.string().min(1).describe('JavaScript that builds the part and ends with return; read model_guide first')
const edits = z
  .array(z.object({ old_text: z.string().min(1), new_text: z.string() }))
  .min(1)
  .optional()
  .describe('Small changes instead of the whole source: each old_text has to occur exactly once in the current source')

function nextSource(current: string, a: { source?: string; edits?: { old_text: string; new_text: string }[] }): string {
  if (!!a.source === !!a.edits) throw new ToolError('Pass either source or edits.')
  try {
    return a.source ?? editSource(current, a.edits!)
  } catch (e) {
    throw new ToolError(e instanceof Error ? e.message : String(e))
  }
}

export function modelToolDefs(scope: Scope): CoordinatorToolDef[] {
  return [
    def(MCP_TOOL_NAMES.modelGuide, `Cheat sheet for building 3D models: functions, rules of thumb, tested examples. Read it once before the first model_check or model_create. ${MODEL_BOUNDARY}`, {}, () => text(modelGuide())),
    def(
      MCP_TOOL_NAMES.modelCheck,
      `Builds a 3D model WITHOUT saving it and returns a picture from four sides, dimensions, volume and warnings (separate bodies, overlaps). Use it to look at your work before model_create or model_update; with section you see the inside. With artifact_id alone it shows the saved model, with artifact_id and edits a changed one. ${MODEL_BOUNDARY}`,
      { source: source.optional(), artifact_id: z.string().optional(), edits, section: sectionIn },
      async (a) => {
        if (!a.source && !a.artifact_id) throw new ToolError('Pass source or artifact_id.')
        const saved = a.artifact_id ? modelOf(scope, a.artifact_id) : null
        const code = a.source || a.edits ? nextSource(saved?.info.source ?? '', a) : saved!.info.source
        return shown(await buildModelPage(saved?.title ?? 'Model', code), 'Built, not saved.', a.section)
      }
    ),
    def(
      MCP_TOOL_NAMES.modelCreate,
      `Creates a NEW 3D model of a physical part (bracket, housing, adapter, holder, gear, …) from code: an artifact the user can turn, section and measure, with a technical drawing and export as STEP, STL and 3MF. For everything that is to be built, printed or machined, instead of an HTML page with three.js. First read model_guide, then look at the result with model_check. Changes go into the existing model with model_update; if this thread already has a model, the tool refuses until you set new_model: true. ${MODEL_BOUNDARY}`,
      { title: z.string().min(1).max(120), source, new_model: z.boolean().optional().describe('Only true if the user explicitly wants an additional, separate model although the thread already has one') },
      async (a) => {
        if (!a.new_model) refuseSecondModel(scope)
        const m = await buildModelPage(a.title, a.source)
        const art = publishModel(scope, a.title, m.html, a.new_model)
        return shown(m, `3D model created: ${art.title} (${art.id}). ${linkHint(art)} Files with artifact_export (step, stl, 3mf, pdf = drawing).`)
      }
    ),
    def(
      MCP_TOOL_NAMES.modelUpdate,
      `Changes a 3D model and saves it as a new version: either the complete new source or edits (exact pieces of the current source, see model_read). ${MODEL_BOUNDARY}`,
      { artifact_id: z.string().min(1), source: source.optional(), edits, note: z.string().optional().describe('Briefly: what changed') },
      async (a) => {
        const saved = modelOf(scope, a.artifact_id)
        const m = await buildModelPage(saved.title, nextSource(saved.info.source, a))
        // The build takes seconds: do not overwrite what someone else has saved in the meantime
        if (getRepo().getArtifact(a.artifact_id)?.version !== saved.version) throw new ToolError('The model was changed in the meantime. Read it again with model_read and repeat the change.')
        const art = saveModelVersion(scope, a.artifact_id, m.html, a.note)
        return shown(m, `Saved: ${art.title} · Version ${art.version}. ${linkHint(art)}`)
      }
    ),
    def(
      MCP_TOOL_NAMES.modelRead,
      'Reads a 3D model: source code, dimensions, parts and warnings. For the picture use model_check with artifact_id.',
      { artifact_id: z.string().min(1), version: z.number().int().positive().optional() },
      (a) => {
        const m = modelOf(scope, a.artifact_id, a.version)
        return text(modelText(m.title, a.artifact_id, m.version, m.info))
      }
    )
  ]
}

export const modelText = (title: string, id: string, version: number, info: ModelInfo): string =>
  `# ${title} (${id}, Version ${version}, 3D model)\n${modelSummary(info)}\n\n\`\`\`js\n${info.source}\n\`\`\`\n\nChange it with model_update.`
