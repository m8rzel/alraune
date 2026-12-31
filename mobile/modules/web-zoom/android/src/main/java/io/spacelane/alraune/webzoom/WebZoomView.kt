package io.spacelane.alraune.webzoom

import android.animation.ValueAnimator
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.pow
import kotlin.math.roundToInt

/** Wraps a WebView. The zoom is the web view's own (like a pinch), so the page is drawn again in full sharpness. */
class WebZoomView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var running: ValueAnimator? = null
  private var installed: ScriptHandler? = null

  /** Runs in every page before its own code */
  var startScript: String? = null
    set(value) {
      if (field == value) return
      field = value
      installStartScript()
    }

  override fun onViewAdded(child: View?) {
    super.onViewAdded(child)
    installStartScript()
  }

  private fun installStartScript() {
    val web = webView(this) ?: return
    installed?.remove()
    installed = null
    // Older system WebViews: the page keeps its own limits
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    installed = startScript?.let { WebViewCompat.addDocumentStartJavaScript(web, it, setOf("*")) }
  }

  /** factor: relative to the current zoom; x, y: the point that stays in place, as a share (0…1) of the visible area */
  fun zoomBy(factor: Double, x: Double, y: Double) {
    val web = webView(this) ?: return
    if (!factor.isFinite() || factor <= 0 || !x.isFinite() || !y.isFinite()) return
    running?.cancel()
    // zoomBy keeps the center in place; the rest of the way to the point is scrolled
    val dx = (x.coerceIn(0.0, 1.0) - 0.5) * web.width
    val dy = (y.coerceIn(0.0, 1.0) - 0.5) * web.height
    var done = 1.0
    running = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 220
      interpolator = DecelerateInterpolator()
      addUpdateListener {
        val next = factor.pow((it.animatedValue as Float).toDouble())
        val step = next / done
        done = next
        if (step == 1.0) return@addUpdateListener
        // Outside of these limits zoomBy throws
        web.zoomBy(step.coerceIn(0.01, 100.0).toFloat())
        web.scrollBy((dx * (step - 1)).roundToInt(), (dy * (step - 1)).roundToInt())
      }
      start()
    }
  }

  override fun onDetachedFromWindow() {
    running?.cancel()
    super.onDetachedFromWindow()
  }

  private fun webView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) webView(view.getChildAt(i))?.let { return it }
    return null
  }
}
