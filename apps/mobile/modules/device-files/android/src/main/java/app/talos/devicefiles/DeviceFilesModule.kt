package app.talos.devicefiles

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException

/**
 * Baixar (src/features/files/device-files.ts): a copy of the file in the phone's Downloads, through MediaStore, which
 * asks no permission from Android 10 on (before it the app falls back to the share sheet, `canSave`). And the pages of
 * a PDF as pictures, since Android's WebView draws none. iOS has its own "Save to Files" and draws PDFs itself.
 */
class DeviceFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun fileOf(uri: String): File =
    File(requireNotNull(Uri.parse(uri).path) { "not a file" })

  private fun <T> withPdf(uri: String, use: (PdfRenderer) -> T): T =
    ParcelFileDescriptor.open(fileOf(uri), ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
      PdfRenderer(descriptor).use(use)
    }

  override fun definition() = ModuleDefinition {
    Name("DeviceFiles")

    Function("canSave") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }

    // True once it is in Downloads. MediaStore renames one that repeats a name ("file (1).pdf").
    AsyncFunction("save") { uri: String, name: String, mime: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@AsyncFunction false
      val resolver = context.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        // Hidden from other apps until whole.
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IOException("Downloads refused the file")
      try {
        val out = resolver.openOutputStream(target) ?: throw IOException("Downloads refused the file")
        out.use { sink -> fileOf(uri).inputStream().use { it.copyTo(sink) } }
        val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        resolver.update(target, done, null, null)
      } catch (e: Exception) {
        resolver.delete(target, null, null)
        throw e
      }
      true
    }

    // Each page's height over its width. Throws on a PDF with a password or one it can't read.
    AsyncFunction("pdfPages") { uri: String ->
      withPdf(uri) { pdf ->
        (0 until pdf.pageCount).map { i -> pdf.openPage(i).use { it.height.toDouble() / it.width } }
      }
    }

    // One page drawn `width` pixels wide, as a picture beside the PDF (kept: the same page isn't drawn twice).
    AsyncFunction("pdfPage") { uri: String, index: Int, width: Int ->
      val source = fileOf(uri)
      val picture = File(source.parentFile, "${source.name}.$index.$width.jpg")
      if (!picture.exists()) {
        withPdf(uri) { pdf ->
          pdf.openPage(index).use { page ->
            // A very tall page is drawn smaller, never past what memory holds.
            var w = width
            var h = (w.toLong() * page.height / page.width).coerceAtLeast(1).toInt()
            if (h > MAX_SIDE) {
              w = (w.toLong() * MAX_SIDE / h).coerceAtLeast(1).toInt()
              h = MAX_SIDE
            }
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            try {
              // A PDF's own paper is see-through.
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              val part = File(source.parentFile, "${picture.name}.${System.nanoTime()}.part")
              part.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 92, it) }
              if (!part.renameTo(picture)) throw IOException("The page was not kept")
            } finally {
              bitmap.recycle()
            }
          }
        }
      }
      Uri.fromFile(picture).toString()
    }
  }

  private companion object {
    const val MAX_SIDE = 6000
  }
}
