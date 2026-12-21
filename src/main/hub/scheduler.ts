// Geplante Aufgaben: täglich/wöchentlich zu einer lokalen Uhrzeit oder alle N Minuten; Auftrag an den Koordinator,
// neuer Thread je Lauf oder Nachricht an einen bestehenden Thread (followup, z. B. „prüfe alle 10 Minuten …“ aus einem Chat).
// Takt im Hauptprozess. Verpasste Läufe (App war aus) werden beim Start genau einmal nachgeholt;
// doppelte Läufe verhindert ein Compare-and-Set auf next_run_at.
// Zeitpläne feuern nur auf dem Gerät, auf dem das Projekt gerade läuft: Ist es an ein anderes Gerät
// übergeben (projects.locked_by_device), ruht der Plan hier (next_run_at = NULL) und wird nach dem
// Zurückholen bzw. Einspielen ab jetzt neu gerechnet – kein Nachholen der Zeit dazwischen.
import { SCHEDULE_MIN_INTERVAL_MINUTES, type ScheduledTask, type ScheduleInput } from '@shared/api/hub'
import { HARNESS_IDS, type HarnessId } from '@shared/types'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { getDispatcher } from './dispatch'
import { emitUi } from '../bus'
import { PRODUCT_NAME } from '@shared/brand'

type Row = Record<string, any>
const db = () => getRepo().db
const TICK_MS = 30_000

// ---------- Berechnung (rein, testbar) ----------

export interface ScheduleRule {
  frequency: 'daily' | 'weekly' | 'interval'
  time: string
  weekdays: number[]
  intervalMinutes?: number | null
}

export function parseTime(time: string): { h: number; m: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim())
  if (!m) throw new Error('Uhrzeit bitte als HH:MM angeben, z. B. 07:30')
  return { h: Number(m[1]), m: Number(m[2]) }
}

/** Nächster Termin streng nach `after` in lokaler Zeit; null, wenn wöchentlich ohne Wochentag. */
export function computeNextRun(rule: ScheduleRule, after: Date): Date | null {
  if (rule.frequency === 'interval') {
    const n = rule.intervalMinutes ?? 0
    if (!(n >= 1)) return null
    // Auf volle Minuten: Termine bleiben ablesbar (14:51 → 15:01), nicht 15:01:37
    const next = new Date(after.getTime() + n * 60_000)
    next.setSeconds(0, 0)
    return next.getTime() > after.getTime() ? next : new Date(next.getTime() + 60_000)
  }
  const { h, m } = parseTime(rule.time)
  const days = rule.frequency === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : rule.weekdays
  if (!days.length) return null
  for (let i = 0; i <= 7; i++) {
    const c = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, h, m, 0, 0)
    if (c.getTime() > after.getTime() && days.includes(c.getDay())) return c
  }
  return null
}

export function validateSchedule(input: ScheduleInput): void {
  if (!input.projectId) throw new Error('Projekt fehlt')
  if (!input.title?.trim()) throw new Error('Titel fehlt')
  if (!input.prompt?.trim()) throw new Error('Auftrag fehlt')
  if (input.frequency !== 'daily' && input.frequency !== 'weekly' && input.frequency !== 'interval') throw new Error('Häufigkeit muss täglich, wöchentlich oder alle N Minuten sein')
  if (input.mode !== 'coordinator' && input.mode !== 'thread' && input.mode !== 'followup') throw new Error('Unbekannte Art der Ausführung')
  if (input.mode === 'followup' && !input.targetThreadId) throw new Error('Thread für die Nachricht fehlt')
  if (input.frequency === 'interval') {
    const n = input.intervalMinutes
    if (typeof n !== 'number' || !Number.isInteger(n)) throw new Error('Abstand bitte in ganzen Minuten angeben')
    if (n < SCHEDULE_MIN_INTERVAL_MINUTES) throw new Error(`Abstand mindestens ${SCHEDULE_MIN_INTERVAL_MINUTES} Minuten`)
    if (n > 7 * 24 * 60) throw new Error('Abstand höchstens 7 Tage (10080 Minuten); sonst täglich oder wöchentlich wählen')
  } else parseTime(input.time)
  if (input.frequency === 'weekly') {
    if (!input.weekdays?.length) throw new Error('Mindestens einen Wochentag wählen')
    if (input.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error('Ungültiger Wochentag')
  }
  if (input.harness && !HARNESS_IDS.includes(input.harness)) throw new Error('Unbekannte Harness')
}

// ---------- Speicher ----------

const mapTask = (r: Row): ScheduledTask => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  frequency: r.frequency,
  time: r.time,
  weekdays: JSON.parse(r.weekdays || '[]') as number[],
  intervalMinutes: r.interval_minutes ?? null,
  mode: r.mode,
  targetThreadId: r.target_thread_id ?? null,
  targetThreadTitle: r.target_thread_id ? (getRepo().getThread(r.target_thread_id)?.title ?? null) : null,
  createdBy: r.created_by ?? null,
  prompt: r.prompt,
  harness: (r.harness as HarnessId | null) ?? null,
  model: r.model ?? null,
  enabled: r.enabled === 1,
  nextRunAt: r.next_run_at ?? null,
  lastRunAt: r.last_run_at ?? null,
  lastThreadId: r.last_thread_id ?? null,
  lastStatus: r.last_status ?? null,
  lastError: r.last_error ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export function getSchedule(id: string): ScheduledTask {
  const r = db().prepare('SELECT * FROM hub_schedules WHERE id = ?').get(id) as Row | undefined
  if (!r) throw new Error('Geplante Aufgabe nicht gefunden')
  return mapTask(r)
}

export function listSchedules(projectId?: string | null): ScheduledTask[] {
  const rows = projectId
    ? db().prepare('SELECT * FROM hub_schedules WHERE project_id = ? ORDER BY created_at').all(projectId)
    : db().prepare('SELECT * FROM hub_schedules ORDER BY created_at').all()
  return (rows as Row[]).map(mapTask)
}

export function saveSchedule(input: ScheduleInput, now = new Date(), createdBy: string | null = null): ScheduledTask {
  validateSchedule(input)
  const repo = getRepo()
  if (!repo.getProject(input.projectId)) throw new Error('Projekt nicht gefunden')
  const targetThreadId = input.mode === 'followup' ? input.targetThreadId! : null
  if (targetThreadId) {
    const t = repo.getThread(targetThreadId)
    if (!t || t.projectId !== input.projectId) throw new Error('Thread für die Nachricht nicht gefunden')
  }
  const weekdays = input.frequency === 'weekly' ? [...new Set(input.weekdays)].sort() : []
  const intervalMinutes = input.frequency === 'interval' ? input.intervalMinutes! : null
  // Bei „alle N Minuten“ spielt die Uhrzeit keine Rolle; gespeichert wird sie trotzdem (Spalte ist NOT NULL)
  const time = input.frequency === 'interval' ? input.time?.trim() || '00:00' : input.time.trim()
  const enabled = input.enabled ?? true
  const next = enabled ? computeNextRun({ frequency: input.frequency, time, weekdays, intervalMinutes }, now) : null
  const ts = nowIso()
  const harness = input.mode === 'thread' ? (input.harness ?? null) : null
  const model = input.mode === 'thread' ? input.model?.trim() || null : null
  if (input.id) {
    getSchedule(input.id)
    db()
      .prepare(
        `UPDATE hub_schedules SET project_id=?, title=?, frequency=?, time=?, weekdays=?, interval_minutes=?, mode=?, target_thread_id=?, prompt=?, harness=?, model=?, enabled=?, next_run_at=?, updated_at=? WHERE id=?`
      )
      .run(input.projectId, input.title.trim(), input.frequency, time, JSON.stringify(weekdays), intervalMinutes, input.mode, targetThreadId, input.prompt.trim(), harness, model, enabled ? 1 : 0, next?.toISOString() ?? null, ts, input.id)
    emitUi({ type: 'schedules.updated', projectId: input.projectId })
    return getSchedule(input.id)
  }
  const id = newId('sch')
  db()
    .prepare(
      `INSERT INTO hub_schedules (id, project_id, title, frequency, time, weekdays, interval_minutes, mode, target_thread_id, prompt, harness, model, enabled, next_run_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, input.projectId, input.title.trim(), input.frequency, time, JSON.stringify(weekdays), intervalMinutes, input.mode, targetThreadId, input.prompt.trim(), harness, model, enabled ? 1 : 0, next?.toISOString() ?? null, createdBy, ts, ts)
  emitUi({ type: 'schedules.updated', projectId: input.projectId })
  return getSchedule(id)
}

export function setScheduleEnabled(id: string, enabled: boolean, now = new Date()): ScheduledTask {
  const t = getSchedule(id)
  // Beim Einschalten ab jetzt neu rechnen: Zeit im ausgeschalteten Zustand wird nicht nachgeholt
  const next = enabled ? computeNextRun(t, now) : null
  db().prepare('UPDATE hub_schedules SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, next?.toISOString() ?? null, nowIso(), id)
  emitUi({ type: 'schedules.updated', projectId: t.projectId })
  return getSchedule(id)
}

export function deleteSchedule(id: string): void {
  const r = db().prepare('SELECT project_id FROM hub_schedules WHERE id = ?').get(id) as Row | undefined
  db().prepare('DELETE FROM hub_schedules WHERE id = ?').run(id)
  if (r) emitUi({ type: 'schedules.updated', projectId: r.project_id })
}

// ---------- Ausführung ----------

function dateLabel(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`
}

/** Text, den ein Thread bei mode=followup je Lauf bekommt. */
export function scheduleMessage(t: Pick<ScheduledTask, 'title' | 'prompt'>): string {
  return `Geplante Aufgabe „${t.title}“ (wiederkehrend, von ${PRODUCT_NAME} ausgelöst): ${t.prompt}`
}

async function execute(t: ScheduledTask, now: Date): Promise<void> {
  try {
    if (t.mode === 'coordinator') {
      await getDispatcher().sendChat(t.projectId, `Geplante Aufgabe „${t.title}“: ${t.prompt}`)
      db().prepare("UPDATE hub_schedules SET last_status = 'ok', last_error = NULL WHERE id = ?").run(t.id)
    } else if (t.mode === 'followup') {
      if (!t.targetThreadId) throw new Error('Kein Thread hinterlegt')
      await getDispatcher().sendToThread(t.targetThreadId, scheduleMessage(t), { from: 'schedule' })
      db().prepare("UPDATE hub_schedules SET last_status = 'ok', last_error = NULL, last_thread_id = ? WHERE id = ?").run(t.targetThreadId, t.id)
    } else {
      const thread = await getDispatcher().startThread({
        projectId: t.projectId,
        title: `${t.title} · ${dateLabel(now)}`,
        prompt: t.prompt,
        harness: t.harness ?? undefined,
        model: t.model ?? undefined
      })
      db().prepare("UPDATE hub_schedules SET last_status = 'ok', last_error = NULL, last_thread_id = ? WHERE id = ?").run(thread.id, t.id)
    }
    getRepo().addEvent('schedule.run', { scheduleId: t.id, mode: t.mode }, t.projectId)
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err)
    db().prepare("UPDATE hub_schedules SET last_status = 'error', last_error = ? WHERE id = ?").run(m, t.id)
    // Ziel-Thread gelöscht: Aufgabe anhalten statt alle paar Minuten erneut scheitern
    if (t.mode === 'followup' && (!t.targetThreadId || !getRepo().getThread(t.targetThreadId)))
      db().prepare('UPDATE hub_schedules SET enabled = 0, next_run_at = NULL WHERE id = ?').run(t.id)
    console.error(`[zeitplan] „${t.title}“ fehlgeschlagen:`, m)
  }
  emitUi({ type: 'schedules.updated', projectId: t.projectId })
}

/**
 * Ein Takt: führt jede fällige Aufgabe genau einmal aus. Fällig = an und next_run_at <= jetzt
 * (auch weit zurückliegende Termine nach einem App-Start zählen nur einmal).
 * Gibt die IDs der ausgeführten Aufgaben zurück.
 */
const ACTIVE_HERE = 'project_id NOT IN (SELECT id FROM projects WHERE locked_by_device IS NOT NULL)'

export async function tickSchedules(now = new Date()): Promise<string[]> {
  const nowIso_ = now.toISOString()
  // Projekt läuft auf einem anderen Gerät → Plan ruht hier
  db().prepare(`UPDATE hub_schedules SET next_run_at = NULL WHERE next_run_at IS NOT NULL AND NOT (${ACTIVE_HERE})`).run()
  // Aufgaben ohne nächsten Termin (Migration, Zurückholen, Einspielen) ab jetzt nachrechnen
  for (const r of db().prepare(`SELECT * FROM hub_schedules WHERE enabled = 1 AND next_run_at IS NULL AND ${ACTIVE_HERE}`).all() as Row[]) {
    const next = computeNextRun(mapTask(r), now)
    if (next) db().prepare('UPDATE hub_schedules SET next_run_at = ? WHERE id = ? AND next_run_at IS NULL').run(next.toISOString(), r.id)
  }
  const due = (db().prepare(`SELECT * FROM hub_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND ${ACTIVE_HERE}`).all(nowIso_) as Row[]).map(mapTask)
  const ran: string[] = []
  for (const t of due) {
    const next = computeNextRun(t, now)
    // Compare-and-Set: nur wer den alten Termin noch vorfindet, darf ausführen
    const res = db()
      .prepare(`UPDATE hub_schedules SET next_run_at = ?, last_run_at = ? WHERE id = ? AND next_run_at = ? AND enabled = 1 AND ${ACTIVE_HERE}`)
      .run(next?.toISOString() ?? null, nowIso_, t.id, t.nextRunAt)
    if (res.changes !== 1) continue
    ran.push(t.id)
    await execute(t, now)
  }
  return ran
}

/** Sofort ausführen, ohne den regulären nächsten Termin zu verschieben. */
export async function runScheduleNow(id: string, now = new Date()): Promise<ScheduledTask> {
  const t = getSchedule(id)
  db().prepare('UPDATE hub_schedules SET last_run_at = ? WHERE id = ?').run(now.toISOString(), id)
  await execute(t, now)
  return getSchedule(id)
}

let timer: ReturnType<typeof setInterval> | null = null
let ticking = false
/** Weitere Arbeit im selben Takt (z. B. Auffrischen der Live-Seiten, runtime/broker.ts), angemeldet von außen */
// Jede Zusatz-Arbeit hat ihren eigenen Riegel: Eine langsame (z. B. viele Aufrufe) hält weder die Zeitpläne noch die anderen auf
const extraTicks: { fn: () => Promise<unknown>; busy: boolean }[] = []
export function onSchedulerTick(fn: () => Promise<unknown>): void {
  extraTicks.push({ fn, busy: false })
}

function runExtraTicks(): void {
  for (const x of extraTicks) {
    if (x.busy) continue
    x.busy = true
    void x
      .fn()
      .catch((err: unknown) => console.error('[zeitplan] Zusatz-Takt fehlgeschlagen:', err instanceof Error ? err.message : err))
      .finally(() => {
        x.busy = false
      })
  }
}

async function safeTick(): Promise<void> {
  runExtraTicks()
  if (ticking) return
  ticking = true
  try {
    await tickSchedules()
  } catch (err) {
    console.error('[zeitplan] Takt fehlgeschlagen:', err instanceof Error ? err.message : err)
  } finally {
    ticking = false
  }
}

/** Startet den Takt (einmal sofort für verpasste Läufe, dann alle 30 s). */
export function startScheduler(firstDelayMs = 5_000): void {
  if (timer) return
  setTimeout(() => void safeTick(), firstDelayMs).unref?.()
  timer = setInterval(() => void safeTick(), TICK_MS)
  timer.unref?.()
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
}
