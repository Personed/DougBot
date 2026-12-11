package app.talos.edgeswipe

import android.graphics.Rect
import android.os.Build
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The agent picker's edge (src/features/chat/EdgePicker.tsx): with gesture navigation, a swipe in from either side is
 * Android's back. A strip of the right edge is excluded from it while a conversation shows the picker, so the pull
 * opens the wheel instead. Android honors at most 200dp of each edge (the screen asks for no more).
 */
class EdgeSwipeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("EdgeSwipe")

    // In dp from the window's top; a height of 0 gives the edge back.
    Function("keepRightEdge") { top: Double, height: Double, width: Double ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@Function
      val view = appContext.currentActivity?.window?.decorView ?: return@Function
      val d = view.resources.displayMetrics.density
      val right = view.width
      view.systemGestureExclusionRects =
        if (height <= 0.0) emptyList()
        else listOf(Rect(right - (width * d).toInt(), (top * d).toInt(), right, ((top + height) * d).toInt()))
    }.runOnQueue(Queues.MAIN)
  }
}
