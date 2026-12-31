package io.spacelane.alraune.webzoom

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

class WebZoomModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AlrauneWebZoom")

    // Android's WebView cannot show PDFs: the app shows the pages as pictures (components/PdfPages.tsx)
    AsyncFunction("pdfPages") { uri: String ->
      open(uri) { pdf ->
        (0 until pdf.pageCount).map { i -> pdf.openPage(i).use { mapOf("width" to it.width, "height" to it.height) } }
      }
    }

    /** One page as a JPEG in Base64, `width` pixels wide */
    AsyncFunction("pdfPage") { uri: String, index: Int, width: Int ->
      open(uri) { pdf ->
        pdf.openPage(index).use { page ->
          // At most about 24 megapixels: very long pages get fewer pixels instead of using up the memory
          val wanted = width.toDouble() / max(1, page.width)
          val most = sqrt(MAX_PIXELS / (max(1, page.width).toDouble() * max(1, page.height)))
          val scale = min(wanted, most)
          val bitmap = Bitmap.createBitmap(max(1, (page.width * scale).roundToInt()), max(1, (page.height * scale).roundToInt()), Bitmap.Config.ARGB_8888)
          try {
            bitmap.eraseColor(Color.WHITE)
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val out = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
          } finally {
            bitmap.recycle()
          }
        }
      }
    }

    View(WebZoomView::class) {
      Prop("startScript") { view: WebZoomView, script: String? ->
        view.startScript = script
      }

      AsyncFunction("zoomBy") { view: WebZoomView, factor: Double, x: Double, y: Double ->
        view.zoomBy(factor, x, y)
      }
    }
  }

  private fun <T> open(uri: String, use: (PdfRenderer) -> T): T {
    val path = requireNotNull(Uri.parse(uri).path) { "No file: $uri" }
    return ParcelFileDescriptor.open(File(path), ParcelFileDescriptor.MODE_READ_ONLY).use { file ->
      PdfRenderer(file).use(use)
    }
  }

  private companion object {
    const val MAX_PIXELS = 24_000_000.0
  }
}
