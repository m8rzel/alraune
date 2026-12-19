// macOS-Mitteilungen: wenn ein Thread auf dich wartet (Entscheidung, Frage) oder fertig/fehlgeschlagen ist.
// Klick holt das Fenster nach vorn. Mitteilungen erscheinen nur, wenn kein Leitstand-Fenster den Fokus hat.
import { app, BrowserWindow, Notification } from 'electron'
import { HARNESS_LABELS } from '@shared/types'
import { getRepo } from '../context'
import { onDecisionCreated } from '../services/decisions'
import { registerStarter } from '../services/startup'
import { onThreadAttention } from './events'
import { fireDueReminders } from './reminders'
import { PRODUCT_NAME } from '@shared/brand'
import { getNotifyPrefs } from '../projects/notify-prefs'
import { plainInline, plainTitle } from '@shared/notice-text'

function focusApp(): void {
  const w = BrowserWindow.getAllWindows()[0]
  if (w) {
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  }
  app.focus({ steal: true })
}

function notify(title: string, body: string): void {
  // Test-Instanzen (LEITSTAND_TEST=1) melden sich nie per System-Mitteilung
  if (!Notification.isSupported() || process.env.LEITSTAND_TEST === '1') return
  if (BrowserWindow.getAllWindows().some((w) => w.isFocused())) return
  const n = new Notification({ title, body: body.slice(0, 240), silent: false })
  n.on('click', focusApp)
  n.show()
}

registerStarter('notify', () => {
  onDecisionCreated((d) => {
    if (!getNotifyPrefs(d.projectId).decisions) return
    const repo = getRepo()
    const t = d.threadId ? repo.getThread(d.threadId) : null
    const p = repo.getProject(d.projectId)
    const title = t ? `„${plainTitle(t.title)}“ braucht dich` : `${p?.name ?? PRODUCT_NAME}: Entscheidung offen`
    notify(title, plainInline(d.question))
  })
  onThreadAttention((a) => {
    const prefs = getNotifyPrefs(a.thread.projectId)
    if (!(a.kind === 'finished' ? prefs.finished : a.kind === 'failed' ? prefs.failed : prefs.decisions)) return
    const p = getRepo().getProject(a.thread.projectId)
    const who = `${HARNESS_LABELS[a.thread.harness]} · ${p?.name ?? ''}`.trim()
    // Mitteilungen zeigen kein Markdown: Titel und erste Zeile als reiner Text
    const title = plainTitle(a.thread.title)
    const text = plainInline(a.text)
    if (a.kind === 'finished') notify(`„${title}“ ist fertig`, `${who}\n${text}`)
    else if (a.kind === 'failed') notify(`„${title}“ ist fehlgeschlagen`, `${who}\n${text}`)
    else notify(`„${title}“ braucht dich`, text)
  })
  // Erinnerungen: jede halbe Minute fällige auslösen
  const tick = () => {
    for (const t of fireDueReminders()) if (getNotifyPrefs(t.projectId).reminders) notify(`Erinnerung: „${plainTitle(t.title)}“`, t.stepText ?? 'Du wolltest dir diesen Thread noch einmal ansehen.')
  }
  tick()
  setInterval(tick, 30_000).unref()
})
