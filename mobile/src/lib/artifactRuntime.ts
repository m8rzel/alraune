// Brücke für Live-Seiten in der Vorschau-WebView. Der Mac liefert die Seite mit demselben Laufzeit-Skript wie am
// Desktop (window.alraune.use); das schickt seine Verbindungsanfrage an window.parent – in der WebView ist das die
// Seite selbst. Dieses Skript (vor dem Inhalt eingesetzt) nimmt sie an, meldet die erlaubten Fähigkeiten und reicht
// jede Anfrage über ReactNativeWebView an die App, die sie per Fernsteuerung auf dem Mac ausführt (nur lesend).
// Nur die Seite selbst, keine eingebetteten Rahmen, bekommt eine Verbindung.
import type { ArtifactRuntime } from '@/api/transport'

export function runtimeBridgeScript(rt: ArtifactRuntime): string {
  const hello = JSON.stringify({ type: 'hello', capabilities: rt.capabilities, userId: rt.userId })
  return `(function () {
  if (window.__lsMobileBridge) return
  window.__lsMobileBridge = true
  var pending = {}, seq = 0
  Object.defineProperty(window, '__lsMobileReply', {
    value: function (id, reply) { var p = pending[id]; if (p) { delete pending[id]; p(reply) } },
    writable: false, configurable: false
  })
  window.addEventListener('message', function (ev) {
    var d = ev.data
    if (!d || d.__ls !== 1 || d.type !== 'runtime' || ev.source !== window || !ev.ports || !ev.ports[0]) return
    var port = ev.ports[0]
    port.onmessage = function (e) {
      var m = e.data
      if (!m || m.type !== 'request' || typeof m.id !== 'number') return
      var id = ++seq
      pending[id] = function (reply) { port.postMessage({ type: 'reply', id: m.id, reply: reply }) }
      window.ReactNativeWebView.postMessage(JSON.stringify({ __lsMobile: 1, id: id, body: m.body }))
    }
    port.start()
    port.postMessage(${hello})
  })
})(); true;`
}
