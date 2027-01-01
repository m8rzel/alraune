// Run: npm test -- --config vitest.mobile.config.ts
// Shallow component interactions with native controls replaced by prop bags.
// The hook harness retains draft state between taps and resets it on remount.
import { beforeEach, expect, it, vi } from 'vitest'
import type { HarnessInfo } from '../mobile/src/api/contract'

const state = vi.hoisted(() => ({
  slots: [] as unknown[], cursor: 0,
  pins: { ids: {} as Record<string, string>, canChange: true },
  error: null as string | null, loading: false,
  call: vi.fn(), reload: vi.fn(), done: vi.fn(), close: vi.fn(), errors: [] as unknown[],
}))
vi.mock('react', async (original) => ({
  ...await original<object>(),
  useState: (initial: unknown) => {
    const index = state.cursor++
    if (!(index in state.slots)) state.slots[index] = initial
    return [state.slots[index], (next: unknown) => { state.slots[index] = typeof next === 'function' ? next(state.slots[index]) : next }]
  }
}))
vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput', Alert: {} }))
vi.mock('lucide-react-native', () => ({ Waypoints: 'Waypoints' }))
vi.mock('@/theme', () => ({ fonts: {}, useTheme: () => ({ c: {} }) }))
vi.mock('@/i18n', () => ({ t: (s: string) => s }))
vi.mock('@/lib/format', () => ({ HARNESS_ORDER: ['claude-code', 'codex'], HARNESS_EFFORTS: { 'claude-code': [], codex: [] }, harnessMeta: (id: string) => ({ label: id }), effortLabel: (s: string) => s }))
vi.mock('@/lib/sidebar', () => ({ inProjectOrder: () => [] }))
vi.mock('@/state/sidebar', () => ({ useSidebar: () => ({ macs: [] }) }))
vi.mock('../mobile/src/components/ProjectIcon', () => ({ ProjectIcon: 'ProjectIcon' }))
vi.mock('../mobile/src/components/Sheet', () => ({ BottomSheet: 'BottomSheet', SheetList: 'SheetList' }))
vi.mock('../mobile/src/components/ui', () => Object.fromEntries(['Button', 'Chip', 'HarnessBadge', 'Label', 'Loading', 'Notice', 'Segmented', 'Txt'].map((s) => [s, s])))
vi.mock('@/lib/useAction', () => ({ useAction: () => async (fn: () => Promise<unknown>) => {
  try { await fn(); return true } catch (e) { state.errors.push(e); return false }
} }))
const harnesses: HarnessInfo[] = [
  { id: 'claude-code', label: 'Claude Code', installed: true, status: 'connected', models: [], accounts: [
    { id: 'main', label: 'Private', plan: null, status: 'connected', isDefault: true },
    { id: 'team', label: 'Team', plan: null, status: 'connected', isDefault: false },
    { id: 'signed-out', label: 'Signed out', plan: null, status: 'not_logged_in', isDefault: false },
  ] },
  { id: 'codex', label: 'Codex', installed: true, status: 'connected', models: [], accounts: [
    { id: 'cx', label: 'Codex account', plan: null, status: 'connected', isDefault: true },
  ] }
]
vi.mock('@/state/data', () => ({ useMacData: (_mac: string, key: string) => key.startsWith('pins:')
  ? { data: state.pins, error: state.error, loading: state.loading, reload: state.reload }
  : { data: harnesses, conn: { transport: { call: state.call } } }
}))
const component = '../mobile/src/components/ThreadSheets'
const { CoordinatorEngineSheet } = await import(component)
const value = { harness: 'claude-code' as const, model: null, effort: null, inherited: true }
const sheet = () => CoordinatorEngineSheet({ visible: true, macId: 'mac', projectId: 'project', value, onDone: state.done, onClose: state.close })
// JSX trees are traversed without mounting native components.
type Node = { type: any; props: any; key?: unknown }
function nodes(node: any): Node[] {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(nodes)
  return [node, ...nodes(node.props?.children), ...nodes(node.props?.footer)]
}
function draft() {
  state.cursor = 0
  const engine = sheet()
  let child = engine.type(engine.props)
  // EngineSheet resets its draft through a key when reopened; mount the draft here.
  state.cursor = 2
  return child.type(child.props) as Node
}
const button = (tree: Node) => nodes(tree).find((n) => n.type === 'Button')!
const accounts = (tree: Node) => nodes(tree).find((n) => n.type === 'SheetList' && n.props.items.some((x: any) => x.id === 'team'))!

beforeEach(() => {
  state.slots = []; state.cursor = 0; state.pins = { ids: {}, canChange: true }; state.error = null; state.loading = false
  state.call.mockReset().mockResolvedValue(undefined); state.reload.mockReset(); state.done.mockReset(); state.close.mockReset(); state.errors = []
})

it('marks the current account, enables account-only Apply, and disables it after picking the original default', () => {
  let tree = draft()
  expect(accounts(tree).props.selected).toBe('main')
  expect(accounts(tree).props.items.find((x: any) => x.id === 'signed-out').disabledHint).toBeTruthy()
  expect(button(tree).props.disabled).toBeTruthy()
  accounts(tree).props.onSelect('team')
  tree = draft()
  expect(accounts(tree).props.selected).toBe('team')
  expect(button(tree).props.disabled).toBeFalsy()
  accounts(tree).props.onSelect('main')
  expect(button(draft()).props.disabled).toBeTruthy()
})

it('saves only the project account and preserves the inherited coordinator', async () => {
  const props = sheet().props
  expect(await props.onApply({ ...value, accountId: 'team' })).toBe(true)
  expect(state.call.mock.calls).toEqual([['accounts.setProject', 'project', 'claude-code', 'team']])
  expect(state.done).toHaveBeenCalledOnce()
})

it('discards a cancelled draft and marks the saved account on reopening', () => {
  accounts(draft()).props.onSelect('team')
  draft().props.onClose()
  expect(state.call).not.toHaveBeenCalled()
  state.slots = []
  expect(accounts(draft()).props.selected).toBe('main')
  state.pins.ids['claude-code'] = 'team'
  state.slots = []
  expect(accounts(draft()).props.selected).toBe('team')
  expect(button(draft()).props.disabled).toBeTruthy()
})

it('shows only accounts of the selected harness', () => {
  const tree = draft()
  nodes(tree).find((n) => n.type === 'SheetList' && n.props.selected === 'claude-code')!.props.onSelect('codex')
  const next = draft()
  expect(nodes(next).find((n) => n.type === 'SheetList' && n.props.selected === 'cx')!.props.items.map((x: any) => x.id)).toEqual(['cx'])
})

it('keeps the dialog open on save failure and refreshes the account state', async () => {
  state.call.mockRejectedValueOnce(new Error('Account removed'))
  expect(await sheet().props.onApply({ ...value, accountId: 'team' })).toBe(false)
  expect(state.done).not.toHaveBeenCalled()
  expect(state.reload).toHaveBeenCalledOnce()
  expect(state.errors).toHaveLength(1)
})

it.each<Record<string, string>>([{}, { 'claude-code': 'main' }])('restores the previous project pin when a combined change fails (%j)', async (ids) => {
  state.pins.ids = ids
  state.call.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Coordinator unavailable'))
  expect(await sheet().props.onApply({ ...value, model: 'opus', accountId: 'team' })).toBe(false)
  expect(state.call.mock.calls.at(-1)).toEqual(['accounts.setProject', 'project', 'claude-code', ids['claude-code'] ?? null])
  expect(state.done).not.toHaveBeenCalled()
})

it('blocks Apply while loading or after a read error and locks account changes on older Macs', () => {
  state.loading = true
  expect(sheet().props.applyDisabled).toBe(true)
  state.loading = false; state.error = 'Offline'
  expect(sheet().props.error).toBe('Offline')
  expect(sheet().props.applyDisabled).toBe(true)
  state.error = null; state.pins.canChange = false
  expect(sheet().props.accounts.fixed('claude-code')).toContain('Update Alraune')
})

it.each([true, false])('closes Apply only after a successful save (success: %s)', async (success) => {
  if (!success) state.call.mockRejectedValueOnce(new Error('Offline'))
  accounts(draft()).props.onSelect('team')
  button(draft()).props.onPress()
  await vi.waitFor(() => expect(button(draft()).props.busy).toBe(false))
  expect(state.close).toHaveBeenCalledTimes(success ? 1 : 0)
  if (!success) expect(accounts(draft()).props.selected).toBe('team')
})
