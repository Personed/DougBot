import ActivityKit
import Foundation

/// A person's work in one workspace, on the lock screen and in the Dynamic Island (docs/adr/doug-0021-lock-screen.md,
/// addendum 2026-12-04): the agent whose work matters most in front, the others as faces. The same file is in the app's
/// module (modules/live-activity/ios): the two must stay equal, field for field, and `ContentState` must match what the
/// server sends (`LiveState` in packages/engine/src/live-activities.ts). A test keeps the copies equal.
public struct DougActivityAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable {
    /// `queued`, `work`, `wait`, `done`, `stopped` or `failed`: the colors, the face's look and the end.
    public var phase: String
    /// The agent in front: its face is the app's drawing of it, in the app group.
    public var agentId: String
    public var agentName: String
    /// Its role in a few words ("Vídeo"); "" without one.
    public var role: String
    /// Its own color ("#rrggbb"): its initial when no face was drawn.
    public var color: String
    /// The line in the phase's color, in the phone's language.
    public var line: String
    /// The question it asks (in quotes) or what it delivered; "" for nothing.
    public var detail: String
    /// Its plan's steps done and in all (0 without a plan).
    public var stepsDone: Int
    public var steps: Int
    /// "3 de 4 · legendas"; "" without a plan.
    public var stepLine: String
    /// When the work in front started (seconds since 1970): the time shown counts from it.
    public var since: Double
    /// How many of the person's runs are open.
    public var open: Int
    /// The open runs' agents, the one in front first (at most three).
    public var faces: [String]
    /// The question's answers the lock screen offers, the first the main one.
    public var answers: [String]
    /// The question they answer; "" without one.
    public var questionId: String
    /// Where a tap opens: the conversation and, when the work is in one, its thread ("").
    public var channelId: String
    public var threadId: String
    /// What it says once it is out of date.
    public var stale: String

    public init(
      phase: String, agentId: String, agentName: String, role: String, color: String, line: String, detail: String,
      stepsDone: Int, steps: Int, stepLine: String, since: Double, open: Int, faces: [String], answers: [String],
      questionId: String, channelId: String, threadId: String, stale: String
    ) {
      self.phase = phase
      self.agentId = agentId
      self.agentName = agentName
      self.role = role
      self.color = color
      self.line = line
      self.detail = detail
      self.stepsDone = stepsDone
      self.steps = steps
      self.stepLine = stepLine
      self.since = since
      self.open = open
      self.faces = faces
      self.answers = answers
      self.questionId = questionId
      self.channelId = channelId
      self.threadId = threadId
      self.stale = stale
    }

    /// A field the server doesn't send (an older or newer one) takes its empty value: the update still shows.
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      phase = (try? c.decode(String.self, forKey: .phase)) ?? "work"
      agentId = (try? c.decode(String.self, forKey: .agentId)) ?? ""
      agentName = (try? c.decode(String.self, forKey: .agentName)) ?? ""
      role = (try? c.decode(String.self, forKey: .role)) ?? ""
      color = (try? c.decode(String.self, forKey: .color)) ?? ""
      line = (try? c.decode(String.self, forKey: .line)) ?? ""
      detail = (try? c.decode(String.self, forKey: .detail)) ?? ""
      stepsDone = (try? c.decode(Int.self, forKey: .stepsDone)) ?? 0
      steps = (try? c.decode(Int.self, forKey: .steps)) ?? 0
      stepLine = (try? c.decode(String.self, forKey: .stepLine)) ?? ""
      since = (try? c.decode(Double.self, forKey: .since)) ?? Date().timeIntervalSince1970
      open = (try? c.decode(Int.self, forKey: .open)) ?? 0
      faces = (try? c.decode([String].self, forKey: .faces)) ?? []
      answers = (try? c.decode([String].self, forKey: .answers)) ?? []
      questionId = (try? c.decode(String.self, forKey: .questionId)) ?? ""
      channelId = (try? c.decode(String.self, forKey: .channelId)) ?? ""
      threadId = (try? c.decode(String.self, forKey: .threadId)) ?? ""
      stale = (try? c.decode(String.self, forKey: .stale)) ?? ""
    }
  }

  /// The product's name ("TALOS", or a client's own) and the workspace's, on the card's top line.
  public var brand: String
  public var orgName: String
  public var orgId: String
  /// Where it follows the person's work from (seconds since 1970): what the app sends back for its updates.
  public var since: Double

  public init(brand: String, orgName: String, orgId: String, since: Double) {
    self.brand = brand
    self.orgName = orgName
    self.orgId = orgId
    self.since = since
  }
}
