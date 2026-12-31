import ExpoModulesCore
import WebKit

public class WebZoomModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AlrauneWebZoom")

    View(WebZoomView.self) {
      AsyncFunction("zoomBy") { (view: WebZoomView, factor: Double, x: Double, y: Double) in
        view.zoomBy(factor, x: x, y: y)
      }
    }
  }
}

/// Wraps a WebView. The zoom is the web view's own (like a pinch), so the page is drawn again in full sharpness.
class WebZoomView: ExpoView {
  /// factor: relative to the current zoom; x, y: the point that stays in place, as a share (0…1) of the visible area
  func zoomBy(_ factor: Double, x: Double, y: Double) {
    guard factor.isFinite, factor > 0, x.isFinite, y.isFinite, let scroll = Self.webView(in: self)?.scrollView else { return }
    let now = scroll.zoomScale
    let target = min(max(now * factor, scroll.minimumZoomScale), scroll.maximumZoomScale)
    guard now > 0, target > 0, abs(target - now) > 0.001 else { return }
    let animated = !UIAccessibility.isReduceMotionEnabled
    // Back to the whole page: zoom(to:) can leave it off by a point
    if target < scroll.minimumZoomScale * 1.005 { return scroll.setZoomScale(scroll.minimumZoomScale, animated: animated) }
    let size = scroll.bounds.size
    let point = CGPoint(x: size.width * min(max(x, 0), 1), y: size.height * min(max(y, 0), 1))
    let origin = CGPoint(
      x: (scroll.contentOffset.x + point.x) / now - point.x / target,
      y: (scroll.contentOffset.y + point.y) / now - point.y / target
    )
    scroll.zoom(
      to: CGRect(origin: origin, size: CGSize(width: size.width / target, height: size.height / target)),
      animated: animated
    )
  }

  private static func webView(in view: UIView) -> WKWebView? {
    if let web = view as? WKWebView { return web }
    for child in view.subviews {
      if let web = webView(in: child) { return web }
    }
    return nil
  }
}
