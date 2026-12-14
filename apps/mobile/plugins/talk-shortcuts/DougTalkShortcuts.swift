import AppIntents
import Foundation

/// The app's shortcuts, ready with nothing to set up: Siri, Spotlight, the Shortcuts app and the Action Button list them
/// (docs/adr/doug-0126-talk-from-the-button.md). Only in the app's own target: the system reads them from there.
struct DougTalkShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: DougTalkIntent(),
      phrases: [
        "Talk to my agent in \(.applicationName)",
        "Talk to \(\.$agent) in \(.applicationName)",
      ],
      // Listed by the Action Button's Shortcut picker under this name, as the control is (doug-0155).
      shortTitle: LocalizedStringResource("control.talk", defaultValue: "Talk to TALOS", table: "DougTalk"),
      systemImageName: "waveform"
    )
    AppShortcut(
      intent: DougDictateIntent(),
      phrases: [
        "Dictate to my agent in \(.applicationName)",
        "Dictate to \(\.$agent) in \(.applicationName)",
      ],
      shortTitle: LocalizedStringResource("control.dictate", defaultValue: "Dictate to TALOS", table: "DougTalk"),
      systemImageName: "mic"
    )
  }
}

/// Called by name from the app's module (modules/talk-entry), which can't import the app's target: the agents Siri
/// knows by name changed.
@objc(DougTalkBridge)
final class DougTalkBridge: NSObject {
  @objc static func refresh() {
    DougTalkShortcuts.updateAppShortcutParameters()
  }
}
