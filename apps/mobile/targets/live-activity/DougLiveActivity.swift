import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// A person's work in a workspace on the lock screen and in the Dynamic Island (docs/adr/doug-0021-lock-screen.md,
/// addendum 2026-12-04): a dark glass card with the green glow under it, the agent's face as the app draws it, the
/// product and workspace in small mono capitals, the agent's name and role, the line in the color of where the work
/// is (green at work, amber waiting on the person, ✓ done), the plan's steps as segments and the time in mono. Waiting
/// on the person, the agent's question and its answers as buttons (the main one green); done, what was delivered.
/// Everything it says comes from the server, in the phone's language.
struct DougLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: DougActivityAttributes.self) { context in
      ActivityCardRouter(context: context)
    } dynamicIsland: { context in
      let s = context.state
      let ink = Ink(dark: true)
      let stale = context.isStale
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          AgentFace(
            agentId: s.agentId, name: s.agentName, color: s.color, look: FaceLook.of(s.phase), dark: true, size: 46
          )
          .padding(.leading, 4)
          .padding(.top, 2)
        }
        DynamicIslandExpandedRegion(.trailing) {
          WhereMark(state: s, ink: ink, size: 20, stale: stale)
            .padding(.trailing, 6)
            .padding(.top, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 2) {
            NameLine(state: s, ink: ink, size: 15)
            Text(stale ? s.stale : s.line)
              .font(.system(size: 13, weight: .medium))
              .foregroundStyle(stale ? ink.text2 : ink.tone(s.phase))
              .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.top, 2)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 8) {
            if !stale && s.steps > 0 && isOpen(s.phase) {
              StepSegments(done: s.stepsDone, total: s.steps, now: s.stepLine.contains("·"), ink: ink)
              HStack {
                Text(s.stepLine).font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(ink.text3)
                  .lineLimit(1)
                Spacer(minLength: 8)
                if s.open > 1 { OthersCount(state: s, ink: ink) }
              }
            } else if !stale && s.open > 1 {
              HStack {
                Spacer(minLength: 0)
                OthersCount(state: s, ink: ink)
              }
            }
            if !stale && !s.detail.isEmpty { Detail(state: s, ink: ink, lines: 2) }
            if !stale && s.phase == "wait" && !s.answers.isEmpty { AnswerButtons(context: context, ink: ink) }
          }
          .padding(.horizontal, 6)
          .padding(.top, 4)
        }
      } compactLeading: {
        Group {
          if s.open > 1 && !stale {
            // Two faces fit beside the camera; the count on the right says how many.
            StackedFaces(ids: Array(s.faces.prefix(2)), look: FaceLook.of(s.phase), dark: true, size: 22)
          } else {
            AgentFace(
              agentId: s.agentId, name: s.agentName, color: s.color, look: FaceLook.of(s.phase), dark: true, size: 24
            )
          }
        }
        .padding(.leading, 2)
      } compactTrailing: {
        CompactMark(state: s, ink: ink, stale: stale)
      } minimal: {
        AgentFace(agentId: s.agentId, name: s.agentName, color: s.color, look: FaceLook.of(s.phase), dark: true, size: 22)
      }
      .widgetURL(link(context))
      .keylineTint(stale ? ink.text3 : ink.glow(s.phase))
    }
    .watchSmartStack()
  }
}

private struct ActivityCardRouter: View {
  let context: ActivityViewContext<DougActivityAttributes>

  var body: some View {
    if #available(iOS 18.0, *) {
      WatchAwareLockCard(context: context)
    } else {
      LockCard(context: context)
    }
  }
}

@available(iOS 18.0, *)
private struct WatchAwareLockCard: View {
  let context: ActivityViewContext<DougActivityAttributes>
  @Environment(\.activityFamily) private var activityFamily

  var body: some View {
    switch activityFamily {
    case .small:
      WatchLiveCard(context: context)
    default:
      LockCard(context: context)
    }
  }
}

/// Tailored Vidro Lima OLED card mirrored onto the Apple Watch Smart Stack (watchOS 11+).
@available(iOS 18.0, *)
private struct WatchLiveCard: View {
  let context: ActivityViewContext<DougActivityAttributes>
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    let ink = Ink(dark: true)
    let s = context.state
    let stale = context.isStale
    let accent = stale ? ink.text3 : ink.glow(s.phase)
    let waiting = !stale && s.phase == "wait"
    let answering = waiting && !s.answers.isEmpty
    let tint = waiting
      ? Color(red: 0x1D / 255, green: 0x1A / 255, blue: 0x14 / 255)
      : Color(red: 0x14 / 255, green: 0x16 / 255, blue: 0x15 / 255)

    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        AgentFace(
          agentId: s.agentId, name: s.agentName, color: s.color, look: FaceLook.of(s.phase), dark: true, size: 22
        )
        Text(s.agentName.uppercased())
          .font(.system(size: 10, weight: .bold, design: .monospaced))
          .tracking(0.6)
          .foregroundStyle(ink.text2)
          .lineLimit(1)
        Spacer(minLength: 4)
        statusBadge(state: s, ink: ink, accent: accent, stale: stale, waiting: waiting)
      }

      if dimmed {
        Text(stale ? s.stale : s.line)
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(stale ? ink.text3 : ink.tone(s.phase))
          .lineLimit(1)
          .opacity(0.8)
        if !stale && s.steps > 0 && isOpen(s.phase) {
          StepSegments(done: s.stepsDone, total: s.steps, now: s.stepLine.contains("·"), ink: ink)
            .opacity(0.75)
        }
      } else {
        if waiting && !s.detail.isEmpty {
          Text(s.detail)
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(ink.text)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
          Text(s.line)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(Palette.attention)
            .lineLimit(1)
        } else {
          Text(stale ? s.stale : s.line)
            .font(.system(size: 12.5, weight: .semibold))
            .foregroundStyle(stale ? ink.text3 : ink.text)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
          if !stale && s.steps > 0 && isOpen(s.phase) {
            StepSegments(done: s.stepsDone, total: s.steps, now: s.stepLine.contains("·"), ink: ink)
            if !s.stepLine.isEmpty {
              Text(s.stepLine)
                .font(.system(size: 10, weight: .medium, design: .monospaced))
                .foregroundStyle(ink.text3)
                .lineLimit(1)
            }
          } else if !stale && !s.detail.isEmpty {
            Detail(state: s, ink: ink, lines: 1)
          }
        }

        if answering {
          HStack(spacing: 6) {
            ForEach(Array(s.answers.prefix(2).enumerated().reversed()), id: \.offset) { index, answer in
              Button(
                intent: DougAnswerIntent(orgId: context.attributes.orgId, questionId: s.questionId, answer: answer)
              ) {
                Text(answer)
                  .font(.system(size: 11.5, weight: .semibold))
                  .lineLimit(1)
                  .minimumScaleFactor(0.8)
                  .frame(maxWidth: .infinity)
                  .frame(height: 26)
                  .foregroundStyle(index == 0 ? Color(red: 0.05, green: 0.08, blue: 0) : ink.text)
                  .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                      .fill(index == 0 ? Palette.green : ink.plate)
                  )
                  .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                      .stroke(index == 0 ? Color.clear : ink.plateLine, lineWidth: 1)
                  )
              }
              .buttonStyle(.plain)
            }
          }
          .padding(.top, 2)
        }
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .overlay(alignment: .bottom) {
      if !stale && !dimmed { Glow(color: accent, inset: 18) }
    }
    .activityBackgroundTint(tint)
    .activitySystemActionForegroundColor(ink.text)
    .widgetURL(link(context))
  }

  @ViewBuilder
  private func statusBadge(
    state: DougActivityAttributes.ContentState, ink: Ink, accent: Color, stale: Bool, waiting: Bool
  ) -> some View {
    if stale {
      EmptyView()
    } else if state.phase == "done" {
      RoundMark(symbol: "checkmark", fill: Palette.green, size: 16)
    } else if state.phase == "failed" {
      RoundMark(symbol: "xmark", fill: Palette.error, size: 16)
    } else if waiting {
      RoundMark(symbol: "hand.raised.fill", fill: Palette.attention, size: 16)
    } else if state.open > 1 {
      Text("+\(state.open - 1)")
        .font(.system(size: 10, weight: .bold, design: .monospaced))
        .foregroundStyle(Palette.green)
    } else {
      Circle()
        .fill(accent)
        .frame(width: 6, height: 6)
        .shadow(color: accent.opacity(dimmed ? 0 : 0.85), radius: 3)
    }
  }
}

private func isOpen(_ phase: String) -> Bool { phase == "work" || phase == "wait" || phase == "queued" }

/// The conversation of the work in front, through the app's own `/link` (it switches to the workspace first).
private func link(_ context: ActivityViewContext<DougActivityAttributes>) -> URL? {
  let s = context.state
  guard !s.channelId.isEmpty else { return URL(string: "talos://link?org=\(context.attributes.orgId)") }
  var url = "talos://link?org=\(context.attributes.orgId)&to=%2Fchat%2F\(s.channelId)"
  if !s.threadId.isEmpty { url += "&thread=\(s.threadId)" }
  return URL(string: url)
}

private struct LockCard: View {
  let context: ActivityViewContext<DougActivityAttributes>
  @Environment(\.colorScheme) private var scheme
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    let s = context.state
    let ink = Ink(scheme)
    let stale = context.isStale
    let tone = stale ? ink.text3 : ink.tone(s.phase)
    // Waiting on an answer the lock screen can give, the question and its buttons take the brand's line: the card
    // stays within the 160 points iOS gives it.
    let answering = !stale && s.phase == "wait" && !s.answers.isEmpty
    VStack(alignment: .leading, spacing: 0) {
      if !answering {
        HStack(spacing: 6) {
          Circle().fill(stale ? ink.text3 : ink.glow(s.phase)).frame(width: 6, height: 6)
            .shadow(color: ink.glow(s.phase).opacity(stale || dimmed ? 0 : 0.9), radius: 3)
          Text("\(context.attributes.brand) · \(context.attributes.orgName)".uppercased())
            .font(.system(size: 10, weight: .semibold, design: .monospaced))
            .tracking(1.2)
            .foregroundStyle(ink.text3)
            .lineLimit(1)
          Spacer(minLength: 8)
          if s.open > 1 && !stale { OthersCount(state: s, ink: ink) }
        }
        .padding(.bottom, 9)
      }
      HStack(alignment: .center, spacing: 10) {
        AgentFace(
          agentId: s.agentId, name: s.agentName, color: s.color, look: FaceLook.of(s.phase), dark: ink.dark, size: 42
        )
        VStack(alignment: .leading, spacing: 2) {
          NameLine(state: s, ink: ink, size: 15)
          Text(stale ? s.stale : s.line)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(tone)
            .lineLimit(1)
        }
        Spacer(minLength: 6)
        WhereMark(state: s, ink: ink, size: 20, stale: stale)
      }
      if !stale && s.steps > 0 && isOpen(s.phase) {
        StepSegments(done: s.stepsDone, total: s.steps, now: s.stepLine.contains("·"), ink: ink)
          .padding(.top, 11)
        Text(s.stepLine)
          .font(.system(size: 11, weight: .medium, design: .monospaced))
          .foregroundStyle(ink.text3)
          .lineLimit(1)
          .padding(.top, 6)
      }
      if !stale && !s.detail.isEmpty {
        Detail(state: s, ink: ink, lines: 2)
          .padding(.top, 9)
      }
      if answering {
        AnswerButtons(context: context, ink: ink).padding(.top, 10)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, 13)
    .padding(.bottom, 14)
    .overlay(alignment: .bottom) {
      if !stale && !dimmed { Glow(color: ink.glow(s.phase)) }
    }
    .activityBackgroundTint(ink.glass)
    .activitySystemActionForegroundColor(ink.text)
    .widgetURL(link(context))
  }
}

/// "Sony  Vídeo": the name, then the role quieter.
private struct NameLine: View {
  let state: DougActivityAttributes.ContentState
  let ink: Ink
  let size: CGFloat

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 5) {
      Text(state.agentName).font(.system(size: size, weight: .bold)).foregroundStyle(ink.text)
      if !state.role.isEmpty {
        Text(state.role).font(.system(size: size - 3.5, weight: .medium)).foregroundStyle(ink.text3)
      }
    }
    .lineLimit(1)
  }
}

/// The card's right side: the time it has been at it (mono, counting by itself), ✓ done, ✕ didn't finish.
private struct WhereMark: View {
  let state: DougActivityAttributes.ContentState
  let ink: Ink
  let size: CGFloat
  let stale: Bool

  var body: some View {
    if stale {
      EmptyView()
    } else if state.phase == "done" {
      RoundMark(symbol: "checkmark", fill: Palette.green, size: size)
    } else if state.phase == "failed" {
      RoundMark(symbol: "xmark", fill: Palette.error, size: size)
    } else if state.phase == "stopped" {
      EmptyView()
    } else {
      Text(Date(timeIntervalSince1970: state.since), style: .timer)
        .font(.system(size: 12, weight: .medium, design: .monospaced))
        .monospacedDigit()
        .foregroundStyle(state.phase == "wait" ? ink.attention : ink.text3)
        .multilineTextAlignment(.trailing)
        .frame(width: 58, alignment: .trailing)
    }
  }
}

/// "+2" beside the faces of the others at work.
private struct OthersCount: View {
  let state: DougActivityAttributes.ContentState
  let ink: Ink

  var body: some View {
    HStack(spacing: 5) {
      StackedFaces(ids: Array(state.faces.dropFirst()), look: "trabalhando", dark: ink.dark, size: 16)
      Text("+\(state.open - 1)")
        .font(.system(size: 11, weight: .bold, design: .monospaced))
        .foregroundStyle(ink.green)
    }
  }
}

/// The question in the agent's words, or what was delivered (its first item in green).
private struct Detail: View {
  let state: DougActivityAttributes.ContentState
  let ink: Ink
  let lines: Int

  var body: some View {
    if state.phase == "done" {
      let parts = state.detail.components(separatedBy: " · ")
      let rest = parts.dropFirst().joined(separator: " · ")
      (Text(parts.first ?? "").foregroundColor(ink.green).fontWeight(.semibold)
        + Text(rest.isEmpty ? "" : " · \(rest)").foregroundColor(ink.text2))
        .font(.system(size: 13, weight: .medium))
        .lineLimit(1)
    } else {
      Text(state.detail)
        .font(.system(size: 14, weight: state.phase == "wait" ? .medium : .regular))
        .foregroundStyle(state.phase == "wait" ? ink.text : ink.text2)
        .lineLimit(lines)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// The question's answers: each one answers it through the app (`DougAnswerIntent`), the phone's owner checked first;
/// the main one in green, on the right.
private struct AnswerButtons: View {
  let context: ActivityViewContext<DougActivityAttributes>
  let ink: Ink

  var body: some View {
    if #available(iOS 17.0, *) {
      let s = context.state
      HStack(spacing: 8) {
        ForEach(Array(s.answers.enumerated().reversed()), id: \.offset) { index, answer in
          Button(
            intent: DougAnswerIntent(orgId: context.attributes.orgId, questionId: s.questionId, answer: answer)
          ) {
            Text(answer)
              .font(.system(size: 14, weight: .semibold))
              .lineLimit(1)
              .minimumScaleFactor(0.85)
              .frame(maxWidth: .infinity)
              .frame(height: 34)
              .foregroundStyle(index == 0 ? Color(red: 0.05, green: 0.08, blue: 0) : ink.text)
              .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .fill(index == 0 ? Palette.green : ink.plate)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .stroke(index == 0 ? Color.clear : ink.plateLine, lineWidth: 1)
              )
          }
          .buttonStyle(.plain)
        }
      }
    }
  }
}

/// The compact island's right side: the others' count when several work, the plan's ring, the time, or how it ended.
private struct CompactMark: View {
  let state: DougActivityAttributes.ContentState
  let ink: Ink
  let stale: Bool

  var body: some View {
    Group {
      if stale {
        Image(systemName: "ellipsis").font(.system(size: 13, weight: .bold)).foregroundStyle(ink.text3)
      } else if state.phase == "wait" {
        RoundMark(symbol: "hand.raised.fill", fill: Palette.attention, size: 20)
      } else if state.phase == "done" {
        RoundMark(symbol: "checkmark", fill: Palette.green, size: 20)
      } else if state.phase == "failed" {
        RoundMark(symbol: "xmark", fill: Palette.error, size: 20)
      } else if state.open > 1 {
        HStack(spacing: 4) {
          Text("\(state.open)").font(.system(size: 13, weight: .bold, design: .monospaced))
          Circle().frame(width: 6, height: 6)
        }
        .foregroundStyle(Palette.green)
      } else if state.steps > 0 && isOpen(state.phase) {
        StepRing(fraction: Double(state.stepsDone) / Double(max(1, state.steps)), color: Palette.green)
      } else if isOpen(state.phase) {
        Text(Date(timeIntervalSince1970: state.since), style: .timer)
          .font(.system(size: 12, weight: .semibold, design: .monospaced))
          .monospacedDigit()
          .foregroundStyle(Palette.green)
          .multilineTextAlignment(.trailing)
          .frame(width: 42, alignment: .trailing)
      } else {
        EmptyView()
      }
    }
    .padding(.trailing, 2)
  }
}
