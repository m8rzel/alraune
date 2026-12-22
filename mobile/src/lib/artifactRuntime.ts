// Bridge for live pages in the preview WebView. The Mac delivers the page with the same runtime script as on the
// desktop (window.alraune.use); it sends its connection request to window.parent – in the WebView that is the
// page itself. This script (inserted before the content) accepts it, reports the allowed capabilities and passes
// every request via ReactNativeWebView to the app, which runs it on the Mac via remote control (read only).
// Only the page itself, no embedded frames, gets a connection.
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
