import AppIntents
import Foundation

// "Falar com o agente" from the Action Button, Siri, Shortcuts, Spotlight and Control Center
// (docs/adr/doug-0126-talk-from-the-button.md). This file is compiled into the app (plugins/with-talk-shortcuts.js,
// always) and into the widget extension (its folder): the system runs an intent that opens the app inside the app, and
// the extension only needs to name it.

/// What the app and its extensions share: the agents' names, the choice made in Atalhos, and the press left for the app.
enum DougTalk {
  static let pressed = Notification.Name("doug.talk.pressed")

  struct Agent: Codable {
    let place: String
    let orgId: String
    let id: String
    let name: String
    let workspace: String
  }

  struct Config: Codable {
    let enabled: Bool
    let mode: String
    let agentName: String?
    let agents: [Agent]
  }

  /// `group.<the app's bundle id>`, the group the share extension already has.
  static var defaults: UserDefaults {
    guard var id = Bundle.main.bundleIdentifier else { return .standard }
    if Bundle.main.bundlePath.hasSuffix(".appex"), let dot = id.lastIndex(of: ".") { id = String(id[..<dot]) }
    return UserDefaults(suiteName: "group.\(id)") ?? .standard
  }

  static var config: Config? {
    guard let data = defaults.data(forKey: "doug.talk.config") else { return nil }
    return try? JSONDecoder().decode(Config.self, from: data)
  }

  /// The link a widget opens. `k` proves that it came from this phone: a site can open the link, never with it.
  static func url(mode: String?) -> URL? {
    var parts = URLComponents()
    parts.scheme = "talos"
    parts.host = "talk"
    var items = [URLQueryItem]()
    if let mode { items.append(URLQueryItem(name: "mode", value: mode)) }
    if let key = defaults.string(forKey: "doug.talk.key") { items.append(URLQueryItem(name: "k", value: key)) }
    parts.queryItems = items.isEmpty ? nil : items
    return parts.url
  }

  /// Leaves the press for the app's JavaScript, which takes it now or once it has started.
  static func press(mode: String?, agent: DougAgentEntity?) {
    var press: [String: Any] = ["at": Date().timeIntervalSince1970 * 1000]
    if let mode { press["mode"] = mode }
    if let agent, let home = config?.agents.first(where: { DougAgentEntity.id(of: $0) == agent.id }) {
      press["place"] = home.place
      press["org"] = home.orgId
      press["agent"] = home.id
    }
    guard let data = try? JSONSerialization.data(withJSONObject: press) else { return }
    defaults.set(data, forKey: "doug.talk.press")
    NotificationCenter.default.post(name: pressed, object: nil)
  }
}

/// An agent the person may pick in Shortcuts or name to Siri.
struct DougAgentEntity: AppEntity {
  static let typeDisplayRepresentation = TypeDisplayRepresentation(
    name: LocalizedStringResource("talk.agent", defaultValue: "Agent", table: "DougTalk")
  )
  static let defaultQuery = DougAgentQuery()

  let id: String
  let name: String
  let workspace: String

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(workspace)")
  }

  static func id(of agent: DougTalk.Agent) -> String { "\(agent.place)|\(agent.orgId)|\(agent.id)" }

  init(_ agent: DougTalk.Agent) {
    id = Self.id(of: agent)
    name = agent.name
    workspace = agent.workspace
  }
}

struct DougAgentQuery: EntityStringQuery {
  private var all: [DougAgentEntity] { (DougTalk.config?.agents ?? []).map(DougAgentEntity.init) }

  func entities(for identifiers: [DougAgentEntity.ID]) async throws -> [DougAgentEntity] {
    all.filter { identifiers.contains($0.id) }
  }

  func entities(matching string: String) async throws -> [DougAgentEntity] {
    all.filter { $0.name.localizedCaseInsensitiveContains(string) }
  }

  func suggestedEntities() async throws -> [DougAgentEntity] { all }
}

/// "Falar com o agente": the way chosen in Atalhos (voice, unless the person picked dictation).
struct DougTalkIntent: AppIntent {
  static let title = LocalizedStringResource("talk.title", defaultValue: "Talk to Agent", table: "DougTalk")
  static let description = IntentDescription(
    LocalizedStringResource(
      "talk.description", defaultValue: "Opens the conversation with the agent already listening.", table: "DougTalk")
  )
  /// The microphone is the app's: it starts in front, and a locked iPhone asks for Face ID or the passcode first.
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

  @Parameter(title: LocalizedStringResource("talk.agent", defaultValue: "Agent", table: "DougTalk"))
  var agent: DougAgentEntity?

  init() {}

  /// A control set up for one agent (docs/adr/doug-0155-iphone-action-button-dictation.md).
  init(agent: DougAgentEntity?) {
    self.agent = agent
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    DougTalk.press(mode: nil, agent: agent)
    return .result()
  }
}

/// "Ditar para o agente": the conversation, already recording a message.
struct DougDictateIntent: AppIntent {
  static let title = LocalizedStringResource("dictate.title", defaultValue: "Dictate to Agent", table: "DougTalk")
  static let description = IntentDescription(
    LocalizedStringResource(
      "dictate.description", defaultValue: "Opens the conversation already recording a message.", table: "DougTalk")
  )
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

  @Parameter(title: LocalizedStringResource("talk.agent", defaultValue: "Agent", table: "DougTalk"))
  var agent: DougAgentEntity?

  init() {}

  /// A control set up for one agent (docs/adr/doug-0155-iphone-action-button-dictation.md).
  init(agent: DougAgentEntity?) {
    self.agent = agent
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    DougTalk.press(mode: "dictate", agent: agent)
    return .result()
  }
}

/// What a control asks when it is set up in Control Center, on the Lock Screen or as the Action Button (iOS 18): which
/// agent it talks or dictates to. Left empty, it follows the choice in Atalhos (docs/adr/doug-0155-iphone-action-button-dictation.md).
@available(iOS 18.0, *)
struct DougControlAgentIntent: ControlConfigurationIntent {
  static let title = LocalizedStringResource("talk.agent", defaultValue: "Agent", table: "DougTalk")
  static let isDiscoverable = false

  @Parameter(title: LocalizedStringResource("talk.agent", defaultValue: "Agent", table: "DougTalk"))
  var agent: DougAgentEntity?

  init() {}
}

#if compiler(>=6.2)
  // iOS 26 reads this instead of `openAppWhenRun`: in front before it runs.
  @available(iOS 26.0, *)
  extension DougTalkIntent {
    static var supportedModes: IntentModes { .foreground(.immediate) }
  }

  @available(iOS 26.0, *)
  extension DougDictateIntent {
    static var supportedModes: IntentModes { .foreground(.immediate) }
  }
#endif
