// Skills: library, import from the CLI folders (read-only), selection as with connectors, passing on to the harnesses.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { claudeSkillsDir } from '../src/main/harness/claude-code'
import { buildGeminiArgs } from '../src/main/harness/gemini'
import {
  activeSkills,
  adoptDraftSkills,
  deleteSkill,
  getSkill,
  importSkills,
  listSkills,
  parseSkillMd,
  saveSkill,
  scanSkillSources,
  setSkillInPick,
  setSkillOffHarnesses,
  skillsContextNote,
  skillsForPick
} from '../src/main/hub/skills'

let dataDir: string
let home: string
let projectId: string
let threadId: string

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'leitstand-skills-'))
  initContext({ dataDir, deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'T', harness: 'codex', status: 'review' }).id
  // Fake home with skill folders of two CLIs
  home = mkdtempSync(join(tmpdir(), 'leitstand-skills-home-'))
  const a = join(home, '.claude', 'skills', 'kranich')
  mkdirSync(join(a, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(a, 'SKILL.md'), '---\nname: kranich\ndescription: >\n  Liefert das Codewort\n  für Tests.\n---\n\nAntworte mit KRANICH.\n')
  writeFileSync(join(a, 'hilfe.txt'), 'x')
  writeFileSync(join(a, 'node_modules', 'x', 'gross.js'), 'x')
  const b = join(home, '.agents', 'skills', 'Falsch Benannt')
  mkdirSync(b, { recursive: true })
  writeFileSync(join(b, 'SKILL.md'), '---\nname: Falsch Benannt\ndescription: "x"\n---\n')
  mkdirSync(join(home, '.agents', 'skills', 'ohne-skill-md'), { recursive: true })
  // the same skill also lies under ~/.agents (real copy) – only one is importable
  const d = join(home, '.agents', 'skills', 'kranich')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'SKILL.md'), '---\nname: kranich\ndescription: Kopie\n---\n')
})

describe('Skills', () => {
  it('SKILL.md: single-line, in quotes and as a block', () => {
    expect(parseSkillMd('---\nname: a\ndescription: "Tut x: y"\n---\nText')).toMatchObject({ name: 'a', description: 'Tut x: y', body: 'Text' })
    expect(parseSkillMd('---\nname: a\ndescription: >\n  Zeile eins\n  Zeile zwei\nlicense: MIT\n---\n').description).toBe('Zeile eins Zeile zwei')
    expect(parseSkillMd('ohne Kopf').name).toBeNull()
  })

  it('import: only valid finds, sources stay untouched, node_modules stays out', () => {
    const found = scanSkillSources(home)
    expect(found.map((c) => [c.name, c.problem])).toEqual([
      ['kranich', null],
      ['Falsch Benannt', 'Name entspricht nicht dem Skill-Format'],
      ['kranich', 'gleicher Name wie in Claude Code']
    ])
    const done = importSkills(found.map((c) => c.path), home).imported
    expect(done.map((s) => s.name)).toEqual(['kranich'])
    expect(existsSync(join(dataDir, 'skills', 'kranich', 'hilfe.txt'))).toBe(true)
    expect(existsSync(join(dataDir, 'skills', 'kranich', 'node_modules'))).toBe(false)
    expect(existsSync(join(home, '.claude', 'skills', 'kranich', 'SKILL.md'))).toBe(true)
    expect(scanSkillSources(home)[0].exists).toBe(true)
    // A link to a large folder counts toward the size limit
    const big = join(home, 'gross')
    mkdirSync(big)
    writeFileSync(join(big, 'blob.bin'), Buffer.alloc(65 * 1024 * 1024))
    const c = join(home, '.claude', 'skills', 'riese')
    mkdirSync(c)
    writeFileSync(join(c, 'SKILL.md'), '---\nname: riese\ndescription: gross\n---\n')
    symlinkSync(big, join(c, 'daten'))
    expect(scanSkillSources(home).find((x) => x.name === 'riese')?.problem).toBe('größer als 64 MB')
    expect(importSkills([c], home).imported).toEqual([])
    // dead link: error reported, no half copy
    const t = join(home, '.claude', 'skills', 'tot')
    mkdirSync(t)
    writeFileSync(join(t, 'SKILL.md'), '---\nname: tot\ndescription: x\n---\n')
    symlinkSync(join(home, 'gibt-es-nicht'), join(t, 'weg'))
    const r = importSkills([t], home)
    expect(r.failed.map((f) => f.name)).toEqual(['tot'])
    expect(existsSync(join(dataDir, 'skills', 'tot'))).toBe(false)
    // Paths not found (e.g. slipped in) are not copied
    expect(importSkills(['/etc'], home).imported).toEqual([])
  })

  it('create, rename, remove (restorable)', () => {
    expect(() => saveSkill({ name: 'Mit Leerzeichen', description: 'x', body: '' })).toThrow()
    saveSkill({ name: 'notiz', description: 'Schreibt Notizen', body: '# Notiz\nSo geht es.' })
    expect(getSkill('notiz').body).toBe('# Notiz\nSo geht es.')
    // Editing keeps the remaining header lines
    const md = join(dataDir, 'skills', 'notiz', 'SKILL.md')
    writeFileSync(md, readFileSync(md, 'utf8').replace('---\n\n', 'license: MIT\nmetadata:\n  author: x\n---\n\n'))
    saveSkill({ name: 'notiz', description: 'Schreibt Notizen', body: 'x', originalName: 'notiz' })
    expect(readFileSync(md, 'utf8')).toContain('license: MIT\nmetadata:\n  author: x\n---')
    setSkillInPick({ kind: 'thread', threadId }, 'notiz', false)
    saveSkill({ name: 'notizen', description: 'Schreibt Notizen', body: 'neu', originalName: 'notiz' })
    expect(skillsForPick({ kind: 'thread', threadId }).find((s) => s.name === 'notizen')?.on).toBe(false)
    // Removing also cleans up the deselection
    expect(listSkills().map((s) => s.name)).toEqual(['kranich', 'notizen'])
    expect(readFileSync(join(dataDir, 'skills', 'notizen', 'SKILL.md'), 'utf8')).toContain('name: notizen')
    deleteSkill('notizen')
    expect(getRepo().getSetting<string[]>(`threads.skillsOff.${threadId}`, [])).not.toContain('notizen')
    expect(listSkills().map((s) => s.name)).toEqual(['kranich'])
    expect(existsSync(join(dataDir, 'skills-entfernt'))).toBe(true)
  })

  it('selection per thread, draft and harness', () => {
    const thread = { kind: 'thread' as const, threadId }
    expect(activeSkills(thread, 'codex').map((s) => s.name)).toEqual(['kranich'])
    setSkillInPick(thread, 'kranich', false)
    expect(skillsForPick(thread)[0].on).toBe(false)
    expect(activeSkills(thread, 'codex')).toEqual([])
    setSkillInPick(thread, 'kranich', true)
    setSkillOffHarnesses('kranich', ['codex'])
    expect(skillsForPick(thread)[0].unavailable).toBe('Für diese Harness abgeschaltet')
    expect(activeSkills(thread, 'codex')).toEqual([])
    expect(activeSkills(thread, 'claude-code').map((s) => s.name)).toEqual(['kranich'])
    setSkillOffHarnesses('kranich', [])
    const draft = { kind: 'draft' as const, projectId }
    setSkillInPick(draft, 'kranich', false)
    const t2 = getRepo().createThread({ projectId, title: 'N', harness: 'codex', status: 'review' }).id
    adoptDraftSkills(projectId, t2)
    expect(activeSkills({ kind: 'thread', threadId: t2 }, 'codex')).toEqual([])
    expect(skillsForPick(draft)[0].on).toBe(true)
  })

  it('passing on: Claude as --add-dir with links, others as an overview, Gemini with a readable folder', () => {
    const skills = activeSkills({ kind: 'thread', threadId }, 'claude-code')
    const dir = claudeSkillsDir(skills)!
    const link = join(dir, '.claude', 'skills', 'kranich')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe(join(dataDir, 'skills', 'kranich'))
    expect(claudeSkillsDir([])).toBeNull()
    expect(skillsContextNote(skills)).toContain(join(dataDir, 'skills', 'kranich', 'SKILL.md'))
    const args = buildGeminiArgs({ threadId, projectId, location: { kind: 'local', cwd: '/tmp' }, prompt: '', systemContext: '', model: null, effort: null, resumeSessionId: null, mcp: null, skills } as never)
    expect(args.join(' ')).toContain(`--include-directories ${join(dataDir, 'skills', 'kranich')}`)
  })
})
