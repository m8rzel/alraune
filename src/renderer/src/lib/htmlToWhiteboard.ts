// „In Whiteboard umwandeln“: aus einer HTML-Seite, die ein Whiteboard nachbaut (Karten, Spalten, Legende, eigene
// Zoomleiste), werden native Elemente – Bereiche aus Spalten/Abschnitten, Notizen aus Karten. Bedienteile der Seite
// (Werkzeugleiste, Suche, Zoom, Legende, Hilfe) fallen weg; die App stellt das selbst. Läuft in der Oberfläche (DOMParser).
import { DRAFT_BOARD_ID, type DesignView, type NoteColor } from '@shared/api/hub'
import { applyWhiteboardOps, type WhiteboardItemInput } from '@shared/whiteboard-ops'
import { invoke } from './api'
import { t } from '@shared/i18n'

const CONTROL = /toolbar|zoom|legend|legende|controls?\b|hint|help|hilfe|minimap|search|suche|tools?\b|menu|header-actions/i
const CARD = /(^|[\s_-])(card|karte|note|notiz|sticky|post-?it|item|node|knoten|box|tile|idea|idee|chip|entry)([\s_-]|$)/i
const GROUP = /(^|[\s_-])(column|spalte|lane|group|gruppe|section|frame|cluster|area|bereich|category|kategorie|bucket|zone|board-col|col)([\s_-]|$)/i
const COLORS: [RegExp, NoteColor][] = [
  [/yellow|gelb/i, 'yellow'],
  [/orange/i, 'orange'],
  [/green|gruen|grün/i, 'green'],
  [/blue|blau/i, 'blue'],
  [/purple|violet|lila/i, 'purple'],
  [/pink|rosa|rose|red|rot/i, 'pink'],
  [/gray|grey|grau/i, 'gray']
]
// Nur Schutz gegen absurde Seiten (keine künstliche Grenze): große Whiteboards zeichnet die Leinwand ohnehin nur im Ausschnitt
const MAX_CARDS = 5000

const clean = (s: string | null | undefined, max = 300) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const tag = (el: Element) => el.tagName.toLowerCase()
const marks = (el: Element) => `${el.getAttribute('class') ?? ''} ${el.id} ${el.getAttribute('data-type') ?? ''}`

function colorOf(el: Element): NoteColor | undefined {
  const hay = `${marks(el)} ${el.getAttribute('data-color') ?? ''} ${el.getAttribute('style') ?? ''}`
  for (const [re, c] of COLORS) if (re.test(hay)) return c
  return undefined
}

/** Text einer Karte: Titel (h3/strong) und Rest als zwei Zeilen */
function cardText(el: Element): string {
  const head = el.querySelector('h1,h2,h3,h4,h5,strong,b,.title,[class*="title"]')
  const title = clean(head?.textContent, 120)
  const all = clean(el.textContent)
  if (title && all.startsWith(title) && all.length > title.length) return `${title}\n${all.slice(title.length).trim()}`.slice(0, 300)
  return all
}

function headingOf(group: Element): string {
  const h = group.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > header, :scope > .title, :scope > [class*="title"], :scope > [class*="head"]')
  return clean(h?.textContent ?? group.getAttribute('aria-label') ?? group.getAttribute('data-title'), 80)
}

export interface WhiteboardExtract {
  title: string | null
  items: WhiteboardItemInput[]
  frames: number
  notes: number
}

/** Liest Bereiche, Notizen und – wenn die Seite sie als data-from/data-to angibt – Verbinder aus einer HTML-Seite. */
export function extractWhiteboard(html: string): WhiteboardExtract {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const el of [...doc.querySelectorAll('script,style,noscript,template,button,input,select,textarea,nav,[role="toolbar"],[aria-hidden="true"]')]) el.remove()
  for (const el of [...doc.querySelectorAll('[class],[id]')]) if (CONTROL.test(marks(el)) && !CARD.test(marks(el))) el.remove()
  const title = clean(doc.querySelector('h1')?.textContent ?? doc.title, 120) || null

  // Karten: innerste Elemente mit Karten-Klasse; sonst Listenpunkte
  let cards = [...doc.body.querySelectorAll('*')].filter((el) => CARD.test(marks(el)) && clean(el.textContent))
  cards = cards.filter((el) => !cards.some((o) => o !== el && el.contains(o)))
  if (!cards.length) cards = [...doc.body.querySelectorAll('li')].filter((el) => clean(el.textContent))
  cards = cards.slice(0, MAX_CARDS)

  const items: WhiteboardItemInput[] = []
  const frameIds = new Map<Element, string>()
  const sourceIds = new Map<string, string>()
  let n = 0
  const frameFor = (card: Element): string | undefined => {
    let el = card.parentElement
    while (el && el !== doc.body) {
      if ((GROUP.test(marks(el)) || tag(el) === 'section') && headingOf(el)) {
        let id = frameIds.get(el)
        if (!id) {
          id = `b${frameIds.size + 1}`
          frameIds.set(el, id)
          items.push({ id, kind: 'frame', text: headingOf(el), color: colorOf(el) })
        }
        return id
      }
      el = el.parentElement
    }
    // Sonst die letzte Überschrift davor
    const all = [...doc.body.querySelectorAll('h2,h3')]
    const before = all.filter((h) => h.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).pop()
    if (!before || !clean(before.textContent)) return undefined
    let id = frameIds.get(before)
    if (!id) {
      id = `b${frameIds.size + 1}`
      frameIds.set(before, id)
      items.push({ id, kind: 'frame', text: clean(before.textContent, 80) })
    }
    return id
  }
  for (const c of cards) {
    const text = cardText(c)
    if (!text) continue
    const id = `n${++n}`
    for (const key of [c.id, c.getAttribute('data-id')]) if (key) sourceIds.set(key, id)
    items.push({ id, kind: 'note', text, color: colorOf(c), frame: frameFor(c) })
  }
  // Verbinder, wenn die Seite sie als Daten führt
  let v = 0
  for (const el of [...doc.querySelectorAll('[data-from][data-to]')]) {
    const from = sourceIds.get(el.getAttribute('data-from') ?? '')
    const to = sourceIds.get(el.getAttribute('data-to') ?? '')
    if (from && to && from !== to) items.push({ id: `v${++v}`, kind: 'connector', from, to, text: clean(el.getAttribute('data-label') ?? el.textContent, 60) })
  }
  // Bereiche zuerst (Kinder verweisen darauf)
  items.sort((a, b) => (a.kind === 'frame' ? 0 : a.kind === 'connector' ? 2 : 1) - (b.kind === 'frame' ? 0 : b.kind === 'connector' ? 2 : 1))
  return { title, items, frames: frameIds.size, notes: n }
}

/**
 * Wandelt ein Design (bzw. einen alten HTML-Entwurf) in ein Whiteboard um – als neue Version; die Seiten bleiben in den
 * früheren Versionen erhalten. Findet sich nichts Sinnvolles, bleibt alles, wie es ist (Rückgabe null mit Grund).
 */
export async function convertToWhiteboard(view: DesignView): Promise<{ view: DesignView | null; reason?: string; failed?: boolean; current?: DesignView }> {
  let converted = false
  try {
    // Erst lesen, dann ändern: findet sich nichts, bleibt das Artefakt unberührt (auch ein alter Entwurf bleibt Entwurf)
    const boards = view.draft ? [{ id: DRAFT_BOARD_ID }] : view.manifest.boards
    const items: WhiteboardItemInput[] = []
    for (const [i, b] of boards.entries()) {
      const html = await invoke('hub.design.boardHtml', view.artifactId, b.id)
      items.push(...prefixed(boards.length > 1 ? i + 1 : 0, extractWhiteboard(html).items))
    }
    if (!items.some((x) => x.kind === 'note')) return { view: null, reason: t('No cards or notes found on the page – it stays a page.') }
    // Vorhandene Elemente bleiben; im Whiteboard gibt es keine Leinwand-Gruppen, sonst wären sie unsichtbar
    const kept = (view.manifest.notes ?? []).filter((n) => n.kind !== 'connector').map((n) => ({ ...n, group: null }))
    const notes = applyWhiteboardOps(kept, { add: items }).notes
    let ids = boards.map((b) => b.id)
    if (view.draft) {
      await invoke('hub.design.convert', view.artifactId)
      converted = true
      ids = (await invoke('hub.design.get', view.artifactId))?.manifest.boards.map((b) => b.id) ?? []
    }
    const next = await invoke('hub.design.change', view.artifactId, { notes, mode: 'whiteboard', remove: ids }, t('Converted to whiteboard'))
    return { view: next }
  } catch (e) {
    // Halb fertig (Entwurf schon zum Design gemacht): den neuen Stand zeigen statt des alten Entwurfs
    const now = converted ? await invoke('hub.design.get', view.artifactId).catch(() => null) : null
    return { view: null, failed: true, current: now ?? undefined, reason: t('Conversion failed: {error}', { error: (e as Error).message }) }
  }
}

/** IDs je Board eindeutig machen (mehrere Boards in einem Whiteboard) */
function prefixed(i: number, items: WhiteboardItemInput[]): WhiteboardItemInput[] {
  if (!i) return items
  const p = (id?: string) => (id ? `s${i}-${id}` : id)
  return items.map((x) => ({ ...x, id: p(x.id), frame: p(x.frame), from: p(x.from), to: p(x.to) }))
}
