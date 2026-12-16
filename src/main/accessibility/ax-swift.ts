// Quelltext des kleinen Swift-Helfers für die App-Steuerung (Bedienungshilfen-API).
// Wird beim ersten Gebrauch mit dem vorhandenen swiftc in den Datenordner kompiliert (keine Installation, keine neue Abhängigkeit).
// Protokoll: eine JSON-Anfrage auf stdin, eine JSON-Antwort auf stdout. Fehler als {"error": code, "message": text}.
// Der Helfer läuft als Kindprozess von Leitstand und nutzt damit dessen Bedienungshilfen-Berechtigung; er fragt sie nie an.

export const AX_SWIFT_SOURCE = String.raw`
import AppKit
import ApplicationServices
import Foundation

struct Req: Decodable {
  let op: String
  let pid: Int32?
  let path: String?
  let text: String?
  let submit: Bool?
  let maxDepth: Int?
  let maxNodes: Int?
}

func emit(_ obj: Any) -> Never {
  if let d = try? JSONSerialization.data(withJSONObject: obj, options: []) { FileHandle.standardOutput.write(d) }
  exit(0)
}
func fail(_ code: String, _ msg: String) -> Never { emit(["error": code, "message": msg]) }

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  let e = AXUIElementCopyAttributeValue(el, name as CFString, &v)
  if e == .apiDisabled { fail("not_trusted", "Bedienungshilfen-Berechtigung fehlt") }
  if e != .success { return nil }
  return v
}
func text(_ v: AnyObject?) -> String? {
  if let s = v as? String { return s }
  if let n = v as? NSNumber { return n.stringValue }
  return nil
}
func kids(_ el: AXUIElement) -> [AXUIElement] { (attr(el, kAXChildrenAttribute as String) as? [AXUIElement]) ?? [] }
func isSecure(_ el: AXUIElement) -> Bool {
  let role = text(attr(el, kAXRoleAttribute as String)) ?? ""
  let sub = text(attr(el, kAXSubroleAttribute as String)) ?? ""
  return role == "AXSecureTextField" || sub == "AXSecureTextField"
}
func clip(_ s: String?, _ n: Int) -> String? {
  guard let s = s, !s.isEmpty else { return nil }
  return s.count > n ? String(s.prefix(n)) + "…" : s
}

/** Wurzeln: Fenster 0..n, "m" = Menüleiste. */
func roots(_ app: AXUIElement) -> [(String, AXUIElement)] {
  var out: [(String, AXUIElement)] = []
  let wins = (attr(app, kAXWindowsAttribute as String) as? [AXUIElement]) ?? []
  for (i, w) in wins.enumerated() { out.append((String(i), w)) }
  if let mb = attr(app, kAXMenuBarAttribute as String) { out.append(("m", mb as! AXUIElement)) }
  return out
}

func resolve(_ app: AXUIElement, _ path: String) -> AXUIElement? {
  let parts = path.split(separator: "/").map(String.init)
  guard let first = parts.first, let root = roots(app).first(where: { $0.0 == first })?.1 else { return nil }
  var el = root
  for p in parts.dropFirst() {
    guard let i = Int(p) else { return nil }
    let c = kids(el)
    if i < 0 || i >= c.count { return nil }
    el = c[i]
  }
  return el
}

var nodeCount = 0
var truncated = false
func node(_ el: AXUIElement, _ path: String, _ depth: Int, _ maxDepth: Int, _ maxNodes: Int) -> [String: Any] {
  nodeCount += 1
  var n: [String: Any] = ["path": path, "role": text(attr(el, kAXRoleAttribute as String)) ?? "?"]
  if let s = text(attr(el, kAXSubroleAttribute as String)) { n["subrole"] = s }
  let title = text(attr(el, kAXTitleAttribute as String)) ?? text(attr(el, kAXDescriptionAttribute as String)) ?? text(attr(el, "AXPlaceholderValue"))
  if let t = clip(title, 120) { n["title"] = t }
  if isSecure(el) { n["secure"] = true } else if let v = clip(text(attr(el, kAXValueAttribute as String)), 200) { n["value"] = v }
  if let en = attr(el, kAXEnabledAttribute as String) as? Bool, !en { n["enabled"] = false }
  if let f = attr(el, kAXFocusedAttribute as String) as? Bool, f { n["focused"] = true }
  var children: [[String: Any]] = []
  let c = kids(el)
  if depth < maxDepth {
    for (i, k) in c.enumerated() {
      if nodeCount >= maxNodes { truncated = true; break }
      children.append(node(k, path + "/" + String(i), depth + 1, maxDepth, maxNodes))
    }
  } else if !c.isEmpty {
    n["more"] = c.count
  }
  n["children"] = children
  return n
}

func runningApp(_ pid: Int32?) -> NSRunningApplication {
  guard let pid = pid, let a = NSRunningApplication(processIdentifier: pid) else { fail("no_app", "App läuft nicht (mehr)") }
  return a
}

func postKey(_ pid: pid_t, _ code: CGKeyCode) {
  for down in [true, false] {
    if let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) { e.postToPid(pid) }
  }
}
func postText(_ pid: pid_t, _ s: String) {
  for ch in s.utf16 {
    var c = ch
    for down in [true, false] {
      if let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) {
        e.keyboardSetUnicodeString(stringLength: 1, unicodeString: &c)
        e.postToPid(pid)
      }
    }
    usleep(4000)
  }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let req = try? JSONDecoder().decode(Req.self, from: input) else { fail("bad_request", "Anfrage nicht lesbar") }

switch req.op {
case "trusted":
  emit(["trusted": AXIsProcessTrusted()])
case "list":
  let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map { a -> [String: Any] in
    ["name": a.localizedName ?? "?", "bundleId": (a.bundleIdentifier as Any?) ?? NSNull(), "pid": Int(a.processIdentifier), "active": a.isActive, "hidden": a.isHidden]
  }
  emit(["apps": apps])
case "focus":
  let a = runningApp(req.pid)
  if a.isHidden { a.unhide() }
  let ok = a.activate(options: [.activateAllWindows])
  emit(["ok": ok])
default:
  break
}

guard AXIsProcessTrusted() else { fail("not_trusted", "Bedienungshilfen-Berechtigung fehlt") }
let a = runningApp(req.pid)
let app = AXUIElementCreateApplication(a.processIdentifier)

switch req.op {
case "tree":
  let maxDepth = max(1, min(req.maxDepth ?? 12, 40))
  let maxNodes = max(10, min(req.maxNodes ?? 400, 3000))
  var list: [[String: Any]] = []
  if let p = req.path, !p.isEmpty {
    guard let el = resolve(app, p) else { fail("no_element", "Element \(p) nicht gefunden – Bedienbaum neu lesen") }
    list.append(node(el, p, 0, maxDepth, maxNodes))
  } else {
    for (key, el) in roots(app) {
      if nodeCount >= maxNodes { truncated = true; break }
      // Menüleiste nur oberste Ebene, sonst wird der Baum riesig
      list.append(node(el, key, 0, key == "m" ? 1 : maxDepth, maxNodes))
    }
  }
  emit(["app": a.localizedName ?? "?", "roots": list, "truncated": truncated, "count": nodeCount])
case "press":
  guard let p = req.path, let el = resolve(app, p) else { fail("no_element", "Element \(req.path ?? "") nicht gefunden – Bedienbaum neu lesen") }
  let role = text(attr(el, kAXRoleAttribute as String)) ?? "?"
  let title = text(attr(el, kAXTitleAttribute as String)) ?? text(attr(el, kAXDescriptionAttribute as String))
  var e = AXUIElementPerformAction(el, kAXPressAction as CFString)
  if e != .success { e = AXUIElementPerformAction(el, "AXPick" as CFString) }
  if e == .apiDisabled { fail("not_trusted", "Bedienungshilfen-Berechtigung fehlt") }
  if e != .success { fail("action_failed", "Element \(p) (\(role)) lässt sich nicht drücken (AX-Fehler \(e.rawValue))") }
  emit(["ok": true, "role": role, "title": (title as Any?) ?? NSNull()])
case "type":
  let s = req.text ?? ""
  var target: AXUIElement? = nil
  if let p = req.path, !p.isEmpty {
    guard let el = resolve(app, p) else { fail("no_element", "Element \(p) nicht gefunden – Bedienbaum neu lesen") }
    target = el
  } else if let f = attr(app, kAXFocusedUIElementAttribute as String) {
    target = (f as! AXUIElement)
  }
  guard let el = target else { fail("no_element", "Kein Eingabefeld fokussiert – path angeben") }
  if isSecure(el) { fail("secure_field", "In Passwortfelder wird nie getippt") }
  let role = text(attr(el, kAXRoleAttribute as String)) ?? "?"
  _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  var settable: DarwinBoolean = false
  AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable)
  var how = "value"
  if settable.boolValue && AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, s as CFString) == .success {
    how = "value"
  } else {
    how = "keys"
    postText(a.processIdentifier, s)
  }
  if req.submit == true { usleep(50000); postKey(a.processIdentifier, 36) }
  emit(["ok": true, "role": role, "how": how])
default:
  fail("bad_request", "Unbekannte Operation \(req.op)")
}
`
