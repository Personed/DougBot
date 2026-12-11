import ActivityKit
import ExpoModulesCore
import Foundation
import UIKit

struct StateInput: Record {
  @Field var phase: String = "work"
  @Field var agentId: String = ""
  @Field var agentName: String = ""
  @Field var role: String = ""
  @Field var color: String = "#d97706"
  @Field var line: String = ""
  @Field var detail: String = ""
  @Field var stepsDone: Int = 0
  @Field var steps: Int = 0
  @Field var stepLine: String = ""
  @Field var since: Double = 0
  @Field var open: Int = 0
  @Field var faces: [String] = []
  @Field var answers: [String] = []
  @Field var questionId: String = ""
  @Field var channelId: String = ""
  @Field var threadId: String = ""
  @Field var stale: String = ""

  var state: DougActivityAttributes.ContentState {
    DougActivityAttributes.ContentState(
      phase: phase, agentId: agentId, agentName: agentName, role: role, color: color, line: line, detail: detail,
      stepsDone: stepsDone, steps: steps, stepLine: stepLine, since: since, open: open, faces: faces,
      answers: answers, questionId: questionId, channelId: channelId, threadId: threadId, stale: stale)
  }
}

struct StartInput: Record {
  @Field var orgId: String = ""
  @Field var orgName: String = ""
  @Field var brand: String = "TALOS"
  @Field var since: Double = 0
  /// When the system shows it as out of date without an update (ms since 1970).
  @Field var staleAt: Double = 0
  @Field var state: StateInput = StateInput()
}

/// Live Activities (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04): the app starts one per workspace when the
/// person sends work to an agent and updates it itself while it runs; its push token goes to the server (`onPushToken`),
/// which updates it while the app is closed where it has its own APNs key. The faces the widget shows are the app's
/// drawings, left in the app group (`saveFace`). A press of its buttons (`DougAnswerIntent`) waits in the app group's
/// defaults for the JavaScript (`takePresses`, `onPress`), which sends it and says so (`pressDone`).
public class LiveActivityModule: Module {
  private var watched = Set<String>()
  /// The newest token of each activity, for `onEnd`.
  private var tokens = [String: String]()
  private var observer: NSObjectProtocol?
  private var background: UIBackgroundTaskIdentifier = .invalid

  public func definition() -> ModuleDefinition {
    Name("LiveActivity")
    Events("onPushToken", "onEnd", "onPress")

    Function("available") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    AsyncFunction("start") { (input: StartInput) async throws -> String? in
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
      for activity in Activity<DougActivityAttributes>.activities where activity.attributes.orgId == input.orgId {
        // One per workspace: a second send there keeps the one going; one already ended there leaves for the new one.
        if activity.activityState == .active || activity.activityState == .stale {
          self.watch(activity)
          return activity.id
        }
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      let attributes = DougActivityAttributes(
        brand: input.brand, orgName: input.orgName, orgId: input.orgId, since: input.since)
      let content = ActivityContent(state: input.state.state, staleDate: Self.date(input.staleAt))
      let activity: Activity<DougActivityAttributes>
      do {
        activity = try Activity.request(attributes: attributes, content: content, pushType: .token)
      } catch {
        // No push token where the app can't get one (a simulator without push, no entitlement): updated by the app.
        activity = try Activity.request(attributes: attributes, content: content, pushType: nil)
      }
      self.watch(activity)
      return activity.id
    }

    AsyncFunction("update") { (id: String, state: StateInput, staleAt: Double) in
      guard let activity = Activity<DougActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
      await activity.update(ActivityContent(state: state.state, staleDate: Self.date(staleAt)))
    }

    AsyncFunction("end") { (id: String, state: StateInput?, dismissAt: Double) in
      guard let activity = Activity<DougActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
      let content = state.map { ActivityContent(state: $0.state, staleDate: nil) }
      let policy: ActivityUIDismissalPolicy =
        dismissAt > Date().timeIntervalSince1970 * 1000
        ? .after(Date(timeIntervalSince1970: dismissAt / 1000)) : .immediate
      await activity.end(content, dismissalPolicy: policy)
    }

    /// The activities on the phone now, as the app follows them.
    Function("list") { () -> [[String: Any]] in
      Activity<DougActivityAttributes>.activities.map { activity in
        [
          "id": activity.id,
          "orgId": activity.attributes.orgId,
          "since": activity.attributes.since,
          "state": Self.word(activity.activityState),
        ]
      }
    }

    /// A face the app drew (a PNG, base64) left where the widget reads it, under the name it reads it by.
    Function("saveFace") { (file: String, png: String) -> Bool in
      guard Self.safe(file), let data = Data(base64Encoded: png), data.count < 400_000, let folder = Self.folder
      else { return false }
      do {
        try data.write(to: folder.appendingPathComponent(file), options: .atomic)
        return true
      } catch {
        return false
      }
    }

    /// The presses of the activities' buttons not taken yet, as JSON, taken out of the queue.
    Function("takePresses") { () -> String in
      let defaults = Self.defaults
      let queue = (defaults.array(forKey: Self.queueKey) as? [[String: String]]) ?? []
      defaults.removeObject(forKey: Self.queueKey)
      let data = (try? JSONSerialization.data(withJSONObject: queue)) ?? Data("[]".utf8)
      return String(data: data, encoding: .utf8) ?? "[]"
    }

    /// The app sent a press (or couldn't): the intent that waits for it ends.
    Function("pressDone") { (id: String, ok: Bool) in
      NotificationCenter.default.post(name: Self.pressed, object: nil, userInfo: ["id": id, "ok": ok])
    }

    /// The time iOS lends an app that just went to the background, to keep its activities up to date meanwhile.
    Function("holdBackground") {
      DispatchQueue.main.async {
        guard self.background == .invalid else { return }
        self.background = UIApplication.shared.beginBackgroundTask(withName: "doug.live") { [weak self] in
          self?.releaseBackground()
        }
      }
    }

    Function("releaseBackground") {
      DispatchQueue.main.async { self.releaseBackground() }
    }

    OnCreate {
      self.observer = NotificationCenter.default.addObserver(
        forName: Self.arrived, object: nil, queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onPress", [:])
      }
      Self.forgetOldFaces()
    }

    OnDestroy {
      if let observer = self.observer { NotificationCenter.default.removeObserver(observer) }
    }

    OnStartObserving {
      for activity in Activity<DougActivityAttributes>.activities { self.watch(activity) }
    }
  }

  private func releaseBackground() {
    guard background != .invalid else { return }
    UIApplication.shared.endBackgroundTask(background)
    background = .invalid
  }

  private func watch(_ activity: Activity<DougActivityAttributes>) {
    guard !watched.contains(activity.id) else { return }
    watched.insert(activity.id)
    let id = activity.id
    let attributes = activity.attributes
    Task { [weak self] in
      for await data in activity.pushTokenUpdates {
        let token = data.map { String(format: "%02x", $0) }.joined()
        self?.tokens[id] = token
        self?.sendEvent(
          "onPushToken",
          ["id": id, "token": token, "orgId": attributes.orgId, "since": attributes.since]
        )
      }
    }
    Task { [weak self] in
      for await state in activity.activityStateUpdates {
        if state == .dismissed || state == .ended {
          self?.sendEvent("onEnd", ["id": id, "token": self?.tokens[id] ?? "", "orgId": attributes.orgId])
          break
        }
      }
    }
  }

  private static let queueKey = "doug.live.presses"
  private static let pressed = Notification.Name("doug.live.pressed")
  private static let arrived = Notification.Name("doug.live.press")

  /// The app group the app shares with its extensions (`group.<bundle id>`, also the share extension's).
  private static var group: String? {
    guard let id = Bundle.main.bundleIdentifier else { return nil }
    return "group.\(id)"
  }

  private static var defaults: UserDefaults {
    group.flatMap { UserDefaults(suiteName: $0) } ?? .standard
  }

  private static var folder: URL? {
    guard let group, let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    let folder = base.appendingPathComponent("live")
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
  }

  /// `<agent id>-<look>-<theme>.png` only: never a path.
  private static func safe(_ file: String) -> Bool {
    file.count < 120 && file.hasSuffix(".png") && !file.contains("/")
      && file.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "." }
  }

  /// Faces no activity showed for a month go (an agent removed, a look changed long ago).
  private static func forgetOldFaces() {
    guard let folder,
      let files = try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
    else { return }
    let old = Date().addingTimeInterval(-30 * 24 * 3600)
    for file in files {
      let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
      if let date, date < old { try? FileManager.default.removeItem(at: file) }
    }
  }

  private static func date(_ ms: Double) -> Date? {
    ms > 0 ? Date(timeIntervalSince1970: ms / 1000) : nil
  }

  private static func word(_ state: ActivityState) -> String {
    switch state {
    case .active: return "active"
    case .ended: return "ended"
    case .dismissed: return "dismissed"
    case .stale: return "stale"
    @unknown default: return "unknown"
    }
  }
}
