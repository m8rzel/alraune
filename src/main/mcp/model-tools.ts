// 3D model tools: build a part from code, look at it, change it. The same for threads of every harness.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { editSource, type ModelInfo } from '@shared/model3d'
import { checkSteps, writtenFor } from '@shared/model-steps'
import type { LoadCase, LoadResult } from '@shared/model-load'
import { buildModelPage, computeLoads, loadPicture, modelFilm, modelPicture, pageWith, stepPictures, type BuiltModel } from '../cad/builder'
import { isModelArtifact, modelInfoOf } from '../cad/models'
import { plainCases, rebuild } from '../cad/sizes'
import type { CoordinatorToolDef } from '../coordinator/tools'
import { getCtx, getRepo } from '../context'
import { getVersionPath } from '../hub/library'
import { MCP_TOOL_NAMES } from './endpoint'
import { asLoads, LOAD_GUIDE, loadsIn, loadText } from './load-schema'
import { MODEL_BOUNDARY, modelGuide, SCENE_GUIDE } from './model-guide'
import { asScenes, scenesIn } from './scene-schema'
import { asSteps, stepsIn } from './steps-schema'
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
    ...(i.parts.length > 1 ? i.parts.map((p) => `- ${p.name}: ${p.size.map((x) => n(x)).join(' × ')} mm, ${n(p.volume / 1000, 3)} cm³${p.bought ? ', bought' : ''}`) : []),
    ...(i.sizes ? [`Sliders: ${i.sizes.map((x) => `${x.label} ${n(x.value)} ${x.unit} (${n(x.min)}–${n(x.max)})`).join(', ')}`] : []),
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

function modelOf(scope: Scope, id: string, version?: number): { title: string; version: number; info: ModelInfo; file: string } {
  artifactOfProject(scope.projectId, id)
  const a = getRepo().getArtifact(id)!
  const v = version ?? a.version
  const path = getVersionPath(id, v)
  if (!isModelArtifact(a.kind, path)) throw new ToolError(`"${a.title}" is not a 3D model. Read it with artifact_read.`)
  const file = join(getCtx().dataDir, 'artifacts', path)
  return { title: a.title, version: v, info: modelInfoOf(file), file }
}

/** Builds and checks take seconds: do not overwrite what someone else has saved in the meantime */
function unchanged(id: string, version: number): void {
  if (getRepo().getArtifact(id)?.version !== version) throw new ToolError('The model was changed in the meantime. Read it again with model_read and repeat the change.')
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
      `Creates a NEW 3D model of a physical part (bracket, housing, adapter, holder, gear, …) from code: an artifact the user can turn, section and measure, with a technical drawing and export as STEP, STL and 3MF. For everything that is to be built, printed or machined, instead of an HTML page with three.js or a CAD library in the working folder, also for large things with many parts: save a first rough version early and refine it with model_update. First read model_guide, then look at the result with model_check. Changes go into the existing model with model_update; if this thread already has a model, the tool refuses until you set new_model: true. ${MODEL_BOUNDARY}`,
      { title: z.string().min(1).max(120), source, new_model: z.boolean().optional().describe('Only true if the user explicitly wants an additional, separate model although the thread already has one') },
      async (a) => {
        if (!a.new_model) refuseSecondModel(scope)
        const m = await buildModelPage(a.title, a.source)
        const art = publishModel(scope, a.title, m.html, a.new_model)
        return shown(m, `3D model created: ${art.title} (${art.id}). ${linkHint(art)} Files with artifact_export (step = everything as put together; stl and 3mf = only the parts to print, next to each other on the plate; pdf = drawing).`)
      }
    ),
    def(
      MCP_TOOL_NAMES.modelUpdate,
      `Changes a 3D model and saves it as a new version: either the complete new source or edits (exact pieces of the current source, see model_read). ${MODEL_BOUNDARY}`,
      { artifact_id: z.string().min(1), source: source.optional(), edits, note: z.string().optional().describe('Briefly: what changed') },
      async (a) => {
        const saved = modelOf(scope, a.artifact_id)
        const m = await rebuild(saved.info, nextSource(saved.info.source, a))
        const tests = saved.info.loads
          ? `\nLoad tests computed again:\n${(m.info.loads ?? []).map(loadText).join('\n')}${m.errors.length ? `\nRemoved because they no longer fit; set them anew with model_loads:\n${m.errors.map((e) => `- ${e}`).join('\n')}` : ''}`
          : ''
        unchanged(a.artifact_id, saved.version)
        const art = saveModelVersion(scope, a.artifact_id, m.html, a.note)
        const wrong = m.info.steps ? checkSteps(m.info.steps, m.info) : null
        const guide = wrong ? `\nThe building instructions stay.${[...wrong.errors, ...wrong.hints].length ? ` They no longer fit, correct them with model_steps:\n${[...wrong.errors, ...wrong.hints].map((e) => `- ${e}`).join('\n')}` : ' Check whether their texts are still right, and send them again with model_steps if sizes in them have changed.'}` : ''
        const again = m.info.scenes ? ' Its scenes in "Try it" stay: check them with model_scenes (artifact_id alone), the shape has changed.' : ''
        return shown(m, `Saved: ${art.title} · Version ${art.version}. ${linkHint(art)}${again}${guide}${tests}`)
      }
    ),
    def(
      MCP_TOOL_NAMES.modelScenes,
      `Shows a saved 3D model in use: the tab "Try it" (in German "Ausprobieren"; name it to the user in their language) with a room, everyday things and actions the user can start; gravity, contact and friction are simulated. scenes replaces ALL scenes of the model (send the unchanged ones again, model_read has them). The answer is a film strip of one action with a report of what fell, moved or overlaps, and the problems of all scenes. Look at the pictures: does the thing hang where it should, does the hand reach it, is everything in view? With check_only: true nothing is saved; save only when it looks right. artifact_id alone plays the saved scenes. Use two or three scenes with one or two actions each, taken from what the part is for.\n${SCENE_GUIDE}\n${MODEL_BOUNDARY} This also applies to objects.`,
      {
        artifact_id: z.string().min(1),
        scenes: scenesIn.optional().describe('All scenes of the model; [] removes the tab'),
        check_only: z.boolean().optional(),
        show: z.object({ scene: z.string(), action: z.string().optional().describe('Label of the action'), seconds: z.number().min(0.5).max(12).optional() }).optional().describe('What the film strip shows; default: first scene, its first action, 3 seconds (5 for place and move)')
      },
      async (a) => {
        const saved = modelOf(scope, a.artifact_id)
        const html = readFileSync(saved.file, 'utf8')
        // An old page may carry an older viewer, so it is put together anew in any case
        const m = await pageWith(html, { scenes: a.scenes ? asScenes(a.scenes) : (saved.info.scenes ?? []) })
        const scenes = m.info.scenes ?? []
        if (!scenes.length && !a.scenes) throw new ToolError('This model has no scenes yet. Pass scenes.')
        const at = a.show ? scenes.findIndex((s) => s.name === a.show!.scene) : 0
        if (at < 0) throw new ToolError(`There is no scene "${a.show!.scene}". Scenes: ${scenes.map((s) => s.name).join(', ')}`)
        const actions = scenes[at]?.actions ?? []
        const act = a.show?.action === undefined ? (actions.length ? 0 : undefined) : actions.findIndex((x) => x.label === a.show!.action)
        if (act === -1) throw new ToolError(`"${scenes[at].name}" has no action "${a.show!.action}". Actions: ${actions.map((x) => x.label).join(', ') || 'none'}`)
        const film = scenes.length ? await modelFilm(m.html, { scene: at, action: act, seconds: a.show?.seconds }) : null
        let head = a.scenes ? 'Checked, not saved.' : 'Saved scenes.'
        if (a.scenes && !a.check_only) {
          unchanged(a.artifact_id, saved.version)
          const art = saveModelVersion(scope, a.artifact_id, m.html)
          head = `Saved: ${art.title} · Version ${art.version}. ${linkHint(art)}`
        }
        const words = [
          head,
          ...(film ? [`"${scenes[at].name}":`, ...film.report] : []),
          ...(film?.problems.length ? ['Problems:', ...film.problems.map((p) => `- ${p}`)] : film ? ['No problems found.'] : []),
          ...(scenes.length && !film?.picture ? ['No pictures: this device cannot draw 3D in the background.'] : [])
        ].join('\n')
        return { content: [{ type: 'text', text: words }, ...(film?.picture ? [{ type: 'image' as const, data: film.picture, mimeType: 'image/png' }] : [])] }
      }
    ),
    def(
      MCP_TOOL_NAMES.modelLoads,
      `Computes whether a saved 3D model holds: each load case becomes a tab named after it, with the stress in colors, the bending, an arrow the user can pull for more or less load, safety factor, load at failure and weak point. Use it when a part carries, holds or clamps something, or the user asks how much it can take. cases replaces ALL load cases (send the unchanged ones again, model_read has them). The answer has the numbers and four pictures of one case: check that hatched areas (white = fixed, violet = load) lie where they should, otherwise the result is worthless. With check_only: true nothing is saved. If a case does not pass, improve the part with model_update at its weak point (the tests are computed again) and tell the user what you changed. ${MODEL_BOUNDARY} This also applies to computing their strength.\n${LOAD_GUIDE}`,
      {
        artifact_id: z.string().min(1),
        cases: loadsIn.optional().describe('All load cases of the model; [] removes the tabs'),
        check_only: z.boolean().optional(),
        show: z.string().optional().describe('Name of the case in the pictures; default: the one with the smallest reserve')
      },
      async (a) => {
        const saved = modelOf(scope, a.artifact_id)
        const cases = a.cases ? asLoads(a.cases) : plainCases(saved.info.loads)
        if (!cases.length && !a.cases) throw new ToolError('This model has no load tests yet. Pass cases.')
        const html = readFileSync(saved.file, 'utf8')
        const { errors, ...loads } = await computeLoads(html, cases)
        if (errors.length) throw new ToolError(`Nothing saved. These cases cannot be computed:\n${errors.map((e) => `- ${e}`).join('\n')}`)
        const m = await pageWith(html, { loads })
        let head = a.cases ? 'Checked, not saved.' : 'Saved load tests, computed again.'
        if (a.cases && !a.check_only) {
          unchanged(a.artifact_id, saved.version)
          const art = saveModelVersion(scope, a.artifact_id, m.html)
          head = `Saved: ${art.title} · Version ${art.version}. ${linkHint(art)}`
        }
        const least = (x: LoadCase & { result: LoadResult }): number => 1 / x.result.peak / (x.required ?? 2)
        const at = a.show === undefined ? loads.cases.reduce((b, c, i) => (least(c) < least(loads.cases[b]) ? i : b), 0) : loads.cases.findIndex((c) => c.name === a.show)
        const picture = loads.cases[at] ? await loadPicture(m.html, at) : null
        const words = [head, ...loads.cases.map(loadText), ...(picture ? [`The pictures show "${loads.cases[at].name}".`] : loads.cases.length ? ['No pictures: this device cannot draw 3D in the background.'] : [])].join('\n')
        return { content: [{ type: 'text', text: words }, ...(picture ? [{ type: 'image' as const, data: picture, mimeType: 'image/png' }] : [])] }
      }
    ),
    def(
      MCP_TOOL_NAMES.modelSteps,
      `Adds building instructions to a saved 3D model: the tab "Instructions" (in German "Anleitung"; name it to the user in their language) with what is needed and one step after the other, in which the new parts slide to their place; they are also in the PDF. Use it when a model has several parts, needs screws, glue or cutting, or the user asks how to build it. The instructions replace the old ones completely. The answer is one picture with all steps: check that the new parts (orange, at their distance) come from a direction in which they really fit, that nothing hides them and that the order works (nothing is locked in before its content is there). With check_only: true nothing is saved; artifact_id alone shows the saved ones. Write like a good furniture manual: one action per step, real sizes and screws, no steps without content. Preparations (printing with position and settings, cutting, drilling) come first. If the parts of a screwed thing are not separate parts of the model, separate them first with model_update. ${MODEL_BOUNDARY}`,
      {
        artifact_id: z.string().min(1),
        instructions: stepsIn.optional().describe('Complete instructions; steps: [] removes the tab'),
        check_only: z.boolean().optional()
      },
      async (a) => {
        const saved = modelOf(scope, a.artifact_id)
        const steps = a.instructions ? writtenFor(asSteps(a.instructions), saved.info) : saved.info.steps
        if (!steps) throw new ToolError('This model has no building instructions yet. Pass instructions.')
        const { errors, hints } = checkSteps(steps, saved.info)
        if (errors.length) throw new ToolError(`Nothing saved.\n${errors.map((e) => `- ${e}`).join('\n')}`)
        const m = await pageWith(readFileSync(saved.file, 'utf8'), { steps })
        const [picture] = steps.steps.length ? await stepPictures(m.html, true) : []
        let head = a.instructions ? 'Checked, not saved.' : 'Saved instructions.'
        if (a.instructions && !a.check_only) {
          unchanged(a.artifact_id, saved.version)
          const art = saveModelVersion(scope, a.artifact_id, m.html)
          head = `Saved: ${art.title} · Version ${art.version}. ${linkHint(art)}`
        }
        const words = [head, ...hints, ...(steps.steps.length && !picture ? ['No pictures: this device cannot draw 3D in the background.'] : [])].join('\n')
        return { content: [{ type: 'text', text: words }, ...(picture ? [{ type: 'image' as const, data: picture, mimeType: 'image/png' }] : [])] }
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

const json = (title: string, x: unknown): string => `\n\n${title}:\n\`\`\`json\n${JSON.stringify(x, null, 1)}\n\`\`\``

export const modelText = (title: string, id: string, version: number, info: ModelInfo): string =>
  [
    `# ${title} (${id}, Version ${version}, 3D model)\n${modelSummary(info)}\n\n\`\`\`js\n${info.source}\n\`\`\``,
    info.scenes ? json('Scenes in "Try it"', info.scenes) : '',
    info.loads ? `${json('Load cases', plainCases(info.loads))}\n${info.loads.map(loadText).join('\n')}` : '',
    info.steps ? json('Building instructions', info.steps) : '',
    `\n\nChange it with model_update${info.scenes ? ', its scenes with model_scenes' : ''}${info.loads ? ', its load cases with model_loads' : ''}${info.steps ? ', its instructions with model_steps' : ''}.`
  ].join('')
