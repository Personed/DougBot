import AVFoundation
import CarPlay
internal import Expo
import React
import Security
import UIKit

/// The app on the car's screen (docs/adr/doug-0130-carplay-voice.md), only in a build made with `TALOS_CARPLAY=1`.
/// The car may open the app with the phone locked and no window at all: React Native then starts with no surface, and
/// the phone's own scene adds its own when it connects. Links, shares and notifications stay the phone scene's.
class DougCarSceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController
  ) {
    DougCarScreen.shared.connect(interfaceController)
    startJavaScript()
  }

  func templateApplicationScene(
    _ scene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    NotificationCenter.default.removeObserver(self)
    DougCarScreen.shared.disconnect()
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    DougCarScreen.shared.front(true)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    DougCarScreen.shared.front(false)
  }

  /// Nothing of ours runs while the keychain can't be read: it would take the person for signed out.
  @objc private func startJavaScript() {
    guard DougCarKeychain.readable else {
      DougCarScreen.shared.showLocked()
      NotificationCenter.default.addObserver(
        self, selector: #selector(startJavaScript),
        name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
      return
    }
    NotificationCenter.default.removeObserver(self)
    guard let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
      let factory = provider.reactNativeFactory
    else { return }
    // In Objective-C: a release build's dev menu configuration is nil where the header says it never is, and Swift traps.
    (NSClassFromString("DougCarLaunch") as? NSObject.Type)?.perform(NSSelectorFromString("startReact:"), with: factory)
  }
}

/// What the app keeps in the keychain opens only with the phone unlocked, and in a car it is locked. This build keeps
/// it readable from the first unlock after a restart on (never before it, and never off this phone's own keychain).
/// Done while the phone is open, as the app leaves, so what was written since is covered too.
@objc(DougCarKeychain)
class DougCarKeychain: NSObject {
  private static let flag = "doug.car.keychain"
  /// expo-secure-store's: the service its items are under, with no authentication and the old name of it.
  private static let services = ["app:no-auth", "app"]

  @objc static func watch() {
    let center = NotificationCenter.default
    for name in [
      UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
      UIApplication.didEnterBackgroundNotification, UIApplication.protectedDataWillBecomeUnavailableNotification,
    ] {
      center.addObserver(forName: name, object: nil, queue: .main) { _ in open() }
    }
  }

  static func open() {
    guard UIApplication.shared.isProtectedDataAvailable else { return }
    var done = true
    for service in services {
      let status = SecItemUpdate(
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary,
        [kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlock] as CFDictionary)
      if status != errSecSuccess && status != errSecItemNotFound { done = false }
    }
    if done { UserDefaults.standard.set(true, forKey: flag) }
  }

  /// Readable now: the phone is open, or everything was opened before and it was unlocked since it restarted (the
  /// defaults themselves can't be read before that).
  static var readable: Bool {
    UIApplication.shared.isProtectedDataAvailable || UserDefaults.standard.bool(forKey: flag)
  }
}

/// The templates, and what the driver presses on them. Every word comes from JavaScript but "locked".
final class DougCarScreen: NSObject, CPInterfaceControllerDelegate {
  static let shared = DougCarScreen()

  private(set) var interface: CPInterfaceController?
  private(set) var active = false
  private var voice: CPVoiceControlTemplate?
  private var list: CPListTemplate?
  var send: (([String: Any]) -> Void)?

  func connect(_ controller: CPInterfaceController) {
    interface = controller
    controller.delegate = self
    let center = NotificationCenter.default
    center.removeObserver(self)
    center.addObserver(
      self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    // A root at once, as CarPlay asks for, before JavaScript has a word to show.
    root(template([state("connecting", ["TALOS"])]))
  }

  func disconnect() {
    NotificationCenter.default.removeObserver(self)
    interface = nil
    voice = nil
    list = nil
    active = false
    send?(["type": "disconnect"])
  }

  func front(_ on: Bool) {
    active = on
    send?(["type": on ? "active" : "background"])
  }

  func showLocked() {
    root(template([state("notice", [NSLocalizedString("locked", tableName: "DougCar", comment: "")])]))
  }

  func showVoice(_ view: [String: Any], done: @escaping (Bool) -> Void) {
    let labels = view["labels"] as? [String: String] ?? [:]
    let states = (view["states"] as? [[String: Any]] ?? []).compactMap { item -> CPVoiceControlState? in
      guard let id = item["id"] as? String, let titles = item["titles"] as? [String] else { return nil }
      let made = state(id, titles, item["seconds"] as? Double ?? 1)
      if #available(iOS 26.4, *) {
        let muted = id == "muted"
        made.actionButtons = [
          button(muted ? "mic.slash.fill" : "mic.fill", labels[muted ? "unmute" : "mute"], "mute"),
          button("xmark", labels["end"], "end"),
        ]
      }
      return made
    }
    guard !states.isEmpty else { return done(false) }
    let made = template(states)
    if #available(iOS 26.4, *) { made.trailingNavigationBarButtons = agentsButton(labels["agents"]) }
    voice = made
    root(made, done: done)
  }

  func setState(_ id: String) {
    voice?.activateVoiceControlState(withIdentifier: id)
  }

  func showNotice(_ view: [String: Any], done: @escaping (Bool) -> Void) {
    voice = nil
    let made = state("notice", view["titles"] as? [String] ?? ["TALOS"])
    let shown: CPVoiceControlTemplate
    if #available(iOS 26.4, *) {
      if let talk = view["talk"] as? String { made.actionButtons = [button("mic.fill", talk, "talk")] }
      shown = template([made])
      shown.trailingNavigationBarButtons = agentsButton(view["agents"] as? String)
    } else {
      shown = template([made])
    }
    root(shown, done: done)
  }

  func showAgents(_ view: [String: Any], done: @escaping (Bool) -> Void) {
    guard let interface else { return done(false) }
    let items = (view["items"] as? [[String: Any]] ?? []).map { item -> CPListItem in
      let detail = item["detail"] as? String ?? ""
      let made = CPListItem(text: item["name"] as? String ?? "", detailText: detail.isEmpty ? nil : detail)
      let id = item["id"] as? String ?? ""
      made.handler = { [weak self] _, completion in
        completion()
        // Chosen: the list leaving is no going back.
        self?.list = nil
        self?.send?(["type": "agent", "id": id])
      }
      return made
    }
    let list = CPListTemplate(title: view["title"] as? String, sections: [CPListSection(items: items)])
    self.list = list
    // The list is the second screen: the limit of this category is three.
    interface.pushTemplate(list, animated: true) { ok, _ in done(ok) }
  }

  // MARK: - What the driver closes with CarPlay's own buttons

  func templateDidDisappear(_ template: CPTemplate, animated: Bool) {
    if template === list {
      list = nil
      send?(["type": "agentsClosed"])
    }
  }

  // MARK: - Pieces

  private func root(_ template: CPTemplate, done: ((Bool) -> Void)? = nil) {
    guard let interface else {
      done?(false)
      return
    }
    list = nil
    interface.setRootTemplate(template, animated: false) { ok, error in
      if let error { NSLog("DougCar: root template refused: %@", error.localizedDescription) }
      done?(ok)
    }
  }

  private func template(_ states: [CPVoiceControlState]) -> CPVoiceControlTemplate {
    CPVoiceControlTemplate(voiceControlStates: states)
  }

  private func state(_ id: String, _ titles: [String], _ seconds: Double = 1) -> CPVoiceControlState {
    CPVoiceControlState(
      identifier: id, titleVariants: titles, image: image(id, seconds), repeats: true)
  }

  /// The Doug in this state, his frames played over `seconds` (scripts/carplay-faces.ts draws them, the plugin puts
  /// them in the app). Never a picture of an answer.
  private func image(_ id: String, _ seconds: Double) -> UIImage? {
    let name = id == "connecting" || id == "listening" || id == "thinking" || id == "speaking" || id == "muted"
      ? id : "notice"
    var frames: [UIImage] = []
    while let frame = UIImage(named: "doug-car-\(name)-\(frames.count)") { frames.append(frame) }
    // Apple plays a cycle of 0.3 to 5 seconds.
    return frames.count > 1 ? UIImage.animatedImage(with: frames, duration: min(5, max(0.3, seconds))) : frames.first
  }

  @available(iOS 26.4, *)
  private func button(_ symbol: String, _ title: String?, _ type: String) -> CPButton {
    let made = CPButton(image: UIImage(systemName: symbol) ?? UIImage()) { [weak self] _ in
      self?.send?(["type": type])
    }
    made.title = title
    return made
  }

  private func agentsButton(_ title: String?) -> [CPBarButton] {
    guard let title else { return [] }
    return [CPBarButton(title: title) { [weak self] _ in self?.send?(["type": "agents"]) }]
  }

  @objc private func interruption(_ note: Notification) {
    guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    if type == .began {
      DispatchQueue.main.async { self.send?(["type": "interrupted"]) }
    } else {
      let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
      let resume = AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume)
      DispatchQueue.main.async { self.send?(["type": "resumed", "resume": resume]) }
    }
  }
}

/// The car's screen for JavaScript (src/features/carplay/native.ts).
@objc(DougCar)
class DougCar: RCTEventEmitter {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["car"] }

  override func startObserving() {
    DispatchQueue.main.async {
      DougCarScreen.shared.send = { [weak self] body in self?.sendEvent(withName: "car", body: body) }
    }
  }

  override func stopObserving() {
    DispatchQueue.main.async { DougCarScreen.shared.send = nil }
  }

  @objc(status:reject:)
  func status(_ resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      let screen = DougCarScreen.shared
      resolve([
        "connected": screen.interface != nil,
        "active": screen.active,
        "mic": Self.microphone,
        "maxItems": Int(CPListTemplate.maximumItemCount),
      ])
    }
  }

  @objc(showVoice:resolve:reject:)
  func showVoice(_ view: [String: Any], resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async { DougCarScreen.shared.showVoice(view) { resolve($0) } }
  }

  @objc(setState:)
  func setState(_ id: String) {
    DispatchQueue.main.async { DougCarScreen.shared.setState(id) }
  }

  @objc(showNotice:resolve:reject:)
  func showNotice(_ view: [String: Any], resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async { DougCarScreen.shared.showNotice(view) { resolve($0) } }
  }

  @objc(showAgents:resolve:reject:)
  func showAgents(_ view: [String: Any], resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async { DougCarScreen.shared.showAgents(view) { resolve($0) } }
  }

  /// Never asked for here: the question would show on the phone, with the person driving.
  private static var microphone: String {
    switch AVAudioSession.sharedInstance().recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }
}
