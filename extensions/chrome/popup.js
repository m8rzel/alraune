// Popup am Symbol: Verbindungsstatus, wer gerade arbeitet, Knopf zur Seitenleiste.
import { connectUi, el, logo } from './client.js'
import { metaLine, statusPill } from './lib.js'

const main = document.getElementById('main')
document.getElementById('logo').replaceWith(logo())
let windowId = null
chrome.windows.getCurrent().then((w) => (windowId = w.id))

connectUi(render)

function render(state) {
  const pill = statusPill(state)
  document.getElementById('pill').dataset.state = pill.state
  document.getElementById('pill-text').textContent = pill.text
  const running = (state.sessions || []).filter((s) => s.running)
  const rows = (state.sessions || []).slice(0, 4).map((s) =>
    el(
      'div',
      { class: 'card', style: 'box-shadow:none' },
      el('div', { class: 'card-top' }, el('div', { class: 'card-title', text: s.threadTitle, style: 'font-size:13.5px' }), el('span', { class: 'chip', 'data-running': String(!!s.running) }, el('span', { class: 'dot' }), el('span', { text: s.running ? 'arbeitet' : 'pausiert' }))),
      el('div', { class: 'meta', text: metaLine(s) }),
      el('div', { class: 'meta', text: s.step || '', style: 'font-family:var(--font);font-size:12px;color:var(--text2);padding-bottom:10px' })
    )
  )
  const summary = !state.app
    ? pill.state === 'setup'
      ? 'Einmal einrichten: Alraune → Einstellungen → Browser für Tests → Chrome-Erweiterung → „Verbindung einrichten“.'
      : 'Alraune ist nicht geöffnet. Die Erweiterung verbindet sich, sobald die App läuft.'
    : running.length
      ? running.length === 1
        ? '1 Agent arbeitet gerade im Browser.'
        : `${running.length} Agenten arbeiten gerade im Browser.`
      : 'Gerade arbeitet kein Agent im Browser.'
  main.replaceChildren(
    el('div', { style: 'padding:12px 14px 4px;color:var(--text2)', text: summary }),
    rows.length ? el('div', { class: 'list', style: 'padding-top:6px' }, ...rows) : null,
    el(
      'div',
      { style: 'padding:6px 14px 4px' },
      el('button', {
        class: 'btn primary',
        style: 'width:100%;height:34px',
        text: 'Seitenleiste öffnen',
        // direkt hier (Klick des Nutzers); über den Hintergrund ginge die Geste verloren
        onclick: () => chrome.sidePanel.open({ windowId }).then(() => window.close(), () => {})
      })
    ),
    el('div', { class: 'foot', text: `Erweiterung ${chrome.runtime.getManifest().version}${state.appVersion ? ` · Alraune ${state.appVersion}` : ''}` })
  )
}
