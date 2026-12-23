// Copy of src/shared/steps.ts (Metro does not resolve paths outside mobile/). Only change it there and copy it over
// here – tests/steps.test.ts keeps both the same.
// History without technical noise: everything an agent does between two answers (tool calls, their output, browser and
// simulator steps, images from tools) becomes one block, shown as a single quiet line.
import type { Message } from '../api/contract'

const isToolImage = (m: Message) => m.kind === 'result_files' && m.meta?.toolImages === true

/** Belongs into the steps line instead of standing on its own. Errors, questions, results and answers never do. */
export function isStep(m: Message): boolean {
  return m.role !== 'user' && (m.kind === 'tool_use' || m.kind === 'tool_result' || m.kind === 'activity' || isToolImage(m))
}

/** Routine notes (routing, own worktree) are in the details; warnings like "works directly in the project folder" stay in the history. */
function isRoutine(m: Message): boolean {
  return m.kind === 'status' && (!!m.meta?.routing || m.meta?.workdir === 'worktree')
}

/** Messages in order without routine notes; consecutive steps as one array. */
export function groupSteps(messages: Message[]): (Message | Message[])[] {
  const out: (Message | Message[])[] = []
  for (const m of messages) {
    if (isStep(m)) {
      const last = out[out.length - 1]
      if (Array.isArray(last)) last.push(m)
      else out.push([m])
    } else if (!isRoutine(m)) out.push(m)
  }
  return out
}

/** How many steps the block stands for: browser and simulator cards describe tool calls that are already counted. */
export function stepCount(list: Message[]): number {
  const uses = list.filter((m) => m.kind === 'tool_use').length
  if (uses) return uses
  const inCards = list.reduce((n, m) => n + (m.kind === 'activity' ? (Array.isArray(m.meta?.steps) ? m.meta.steps.length : 1) : 0), 0)
  return inCards || list.length
}

export interface StepRow {
  id: string
  label: string
  /** Same step several times in a row. */
  count: number
  /** Commands and output, only shown after tapping the row. */
  details: Message[]
}

/** Rows of the opened block: one per kind of step in a row, with the output of its calls. Cards and images only repeat the calls. */
export function stepRows(list: Message[], labelOf: (m: Message) => string): StepRow[] {
  const hasCalls = list.some((m) => m.kind === 'tool_use')
  const rows: StepRow[] = []
  const rowOfTool = new Map<unknown, StepRow>()
  for (const m of list) {
    const last = rows[rows.length - 1]
    if (m.kind === 'tool_result') {
      const row = (m.meta?.toolId !== undefined ? rowOfTool.get(m.meta.toolId) : undefined) ?? last
      if (row) row.details.push(m)
      else rows.push({ id: m.id, label: labelOf(m), count: 1, details: [m] })
      continue
    }
    if (m.kind !== 'tool_use' && hasCalls) continue
    const label = labelOf(m)
    let row = last
    if (row?.label === label) row.count += 1
    else rows.push((row = { id: m.id, label, count: 1, details: [] }))
    if (m.kind === 'tool_use') {
      row.details.push(m)
      if (m.meta?.toolId !== undefined) rowOfTool.set(m.meta.toolId, row)
    }
  }
  return rows
}

/** Step text of a running thread without tool identifiers ("Alraune: sim_tap") and raw commands; null = just "Working …". */
export function plainStepText(text: string | null | undefined): string | null {
  const s = text?.trim()
  if (!s) return null
  if (/^[\w .-]+: [a-z0-9]+([_-][a-z0-9]+)*$/.test(s)) return null
  if (/^MCP: |^\$ |^(Runs|Führt) [“„]/.test(s)) return null
  if (/^[A-Za-z]+(_\w+|[a-z][A-Z]\w*)$/.test(s)) return null // bare tool name ("get_repo", "ToolSearch")
  return s
}
