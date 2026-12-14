package app.talos.talkentry

import android.app.StatusBarManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The app's side of the phone's talk buttons: the proof of a press, and turning each one on. */
class TalkEntryModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun component(name: String) = ComponentName(context.packageName, "app.talos.talkentry.$name")

  private fun isOn(name: String) =
    context.packageManager.getComponentEnabledSetting(component(name)) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

  private fun turn(name: String, on: Boolean) =
    context.packageManager.setComponentEnabledSetting(
      component(name),
      if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
      PackageManager.DONT_KILL_APP,
    )

  private fun start(intent: Intent): Boolean =
    try {
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    } catch (_: Exception) {
      false
    }

  override fun definition() = ModuleDefinition {
    Name("TalkEntry")

    // Whether this link's code came from a button of ours, once.
    Function("consume") { code: String -> TalkTickets.consume(code) }

    // Android's buttons show no name and keep nothing: the app's JS decides who answers when one is pressed.
    Function("configure") { _: Map<String, Any?>? -> }

    Function("state") {
      mapOf(
        "samsung" to Build.MANUFACTURER.equals("samsung", ignoreCase = true),
        "canAddTile" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU),
        "canAddWidget" to
          (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            AppWidgetManager.getInstance(context).isRequestPinAppWidgetSupported),
        "icon" to isOn("TalkIcon"),
        "assistant" to isOn("TalkAssistant"),
      )
    }

    // The system asks the person; the tile and the widget are added only with their yes.
    // "there": it was in the panel already, and the system shows nothing.
    AsyncFunction("addTile") { promise: Promise ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@AsyncFunction promise.resolve("failed")
      context
        .getSystemService(StatusBarManager::class.java)
        .requestAddTileService(
          component("TalkTileService"),
          context.getString(R.string.doug_talk_talk_long),
          Icon.createWithResource(context, R.drawable.doug_talk_mic),
          context.mainExecutor,
        ) { result ->
          promise.resolve(
            when (result) {
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> "there"
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED -> "added"
              StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> "no"
              else -> "failed"
            },
          )
        }
    }

    AsyncFunction("addWidget") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        AppWidgetManager.getInstance(context).requestPinAppWidget(component("TalkWidgetProvider"), null, null)
    }

    // A second entry in the phone's app list, which the side key can open.
    AsyncFunction("setIcon") { on: Boolean -> turn("TalkIcon", on) }

    AsyncFunction("setAssistant") { on: Boolean -> turn("TalkAssistant", on) }

    // Where the phone's assistant is chosen: the person picks it there, the app can't.
    AsyncFunction("openAssistantSettings") {
      start(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)) ||
        start(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS)) ||
        start(Intent(Settings.ACTION_SETTINGS))
    }
  }
}
