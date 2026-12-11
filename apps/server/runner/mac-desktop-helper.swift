#!/usr/bin/env swift
// Native macOS Computer Use helper (docs/adr/doug-0100-vps-to-mac-direct-bridge.md, ADR 0031 §7).
// Communicates over stdin/stdout JSON lines using Apple Accessibility (AXUIElement),
// CoreGraphics (CGEvent, idle time), AppKit (NSWorkspace), and screencapture.
// No Xvnc, no XFCE, no third-party dependencies.

import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

struct HelperReply: Encodable {
    let ok: Bool
    let data: [String: AnyCodable]?
    let error: String?
    let code: String?
}

struct AnyCodable: Encodable {
    let value: Any

    init(_ value: Any) {
        self.value = value
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch value {
        case let v as Bool:
            try container.encode(v)
        case let v as Int:
            try container.encode(v)
        case let v as Double:
            try container.encode(v)
        case let v as String:
            try container.encode(v)
        case let v as [Any]:
            try container.encode(v.map { AnyCodable($0) })
        case let v as [String: Any]:
            try container.encode(v.mapValues { AnyCodable($0) })
        default:
            try container.encodeNil()
        }
    }
}

func writeReply(_ reply: HelperReply) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(reply), let text = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((text + "\n").data(using: .utf8)!)
    }
}

func screenSize() -> (width: Int, height: Int) {
    let bounds = CGDisplayBounds(CGMainDisplayID())
    return (Int(bounds.width), Int(bounds.height))
}

func idleSeconds() -> Double {
    let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]
    var best = Double.greatestFiniteMagnitude
    for ev in events {
        let secs = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: ev)
        if secs >= 0 && secs < best {
            best = secs
        }
    }
    return best == Double.greatestFiniteMagnitude ? 9999.0 : best
}

func axString(_ el: AXUIElement, _ attr: String) -> String? {
    var val: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    guard err == .success, let str = val as? String else { return nil }
    return str
}

func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    var val: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    guard err == .success, let num = val as? NSNumber else { return nil }
    return num.boolValue
}

func axBounds(_ el: AXUIElement) -> [String: Int]? {
    var posVal: AnyObject?
    var sizeVal: AnyObject?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posVal) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeVal) == .success,
          let posAx = posVal, let sizeAx = sizeVal else {
        return nil
    }
    var point = CGPoint.zero
    var size = CGSize.zero
    if AXValueGetValue(posAx as! AXValue, .cgPoint, &point) &&
       AXValueGetValue(sizeAx as! AXValue, .cgSize, &size) {
        return [
            "x": Int(point.x),
            "y": Int(point.y),
            "width": max(0, Int(size.width)),
            "height": max(0, Int(size.height)),
        ]
    }
    return nil
}

func collectNodes(_ el: AXUIElement, depth: Int, maxDepth: Int, maxNodes: Int, out: inout [[String: Any]]) {
    if depth > maxDepth || out.count >= maxNodes { return }
    let role = axString(el, kAXRoleAttribute) ?? ""
    let title = axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? ""
    let value = axString(el, kAXValueAttribute) ?? ""
    let enabled = axBool(el, kAXEnabledAttribute) ?? true
    let focused = axBool(el, kAXFocusedAttribute) ?? false
    if !role.isEmpty {
        var item: [String: Any] = [
            "role": role,
            "name": String(title.prefix(200)),
            "depth": depth,
            "enabled": enabled,
            "focused": focused,
        ]
        if !value.isEmpty {
            item["value"] = String(value.prefix(500))
        }
        if let bounds = axBounds(el) {
            item["bounds"] = bounds
        }
        out.append(item)
    }
    var childrenVal: AnyObject?
    if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &childrenVal) == .success,
       let children = childrenVal as? [AXUIElement] {
        for child in children {
            if out.count >= maxNodes { break }
            collectNodes(child, depth: depth + 1, maxDepth: maxDepth, maxNodes: maxNodes, out: &out)
        }
    }
}

func handleLook() -> HelperReply {
    guard AXIsProcessTrusted() else {
        return HelperReply(ok: false, data: nil, error: "Accessibility permission is required.", code: "not_allowed")
    }
    let front = NSWorkspace.shared.frontmostApplication
    let appName = front?.localizedName ?? "Desktop"
    let pid = front?.processIdentifier ?? 0
    var nodes: [[String: Any]] = []
    var winTitle = ""
    var isDialog = false
    if pid > 0 {
        let axApp = AXUIElementCreateApplication(pid)
        var winVal: AnyObject?
        if AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &winVal) == .success,
           let win = winVal {
            let axWin = win as! AXUIElement
            winTitle = axString(axWin, kAXTitleAttribute) ?? ""
            let subrole = axString(axWin, kAXSubroleAttribute) ?? ""
            isDialog = subrole.lowercased().contains("dialog") || subrole.lowercased().contains("sheet")
            collectNodes(axWin, depth: 0, maxDepth: 6, maxNodes: 250, out: &nodes)
        }
    }
    let size = screenSize()
    return HelperReply(
        ok: true,
        data: [
            "app": AnyCodable(appName),
            "title": AnyCodable(winTitle),
            "isDialog": AnyCodable(isDialog),
            "screen": AnyCodable(["width": size.width, "height": size.height]),
            "nodes": AnyCodable(nodes),
            "idleSeconds": AnyCodable(idleSeconds()),
        ],
        error: nil,
        code: nil
    )
}

func postMouse(_ type: CGEventType, x: Double, y: Double, button: CGMouseButton = .left, clickCount: Int64 = 1) {
    let pt = CGPoint(x: x, y: y)
    guard let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: pt, mouseButton: button) else { return }
    ev.setIntegerValueField(.mouseEventClickState, value: clickCount)
    ev.post(tap: .cghidEventTap)
}

func postText(_ text: String) {
    for scalar in text.unicodeScalars {
        var ch = UniChar(scalar.value & 0xffff)
        if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
            down.keyboardSetUnicodeString(stringLength: 1, unicodeString: &ch)
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
            up.keyboardSetUnicodeString(stringLength: 1, unicodeString: &ch)
            up.post(tap: .cghidEventTap)
        }
    }
}

func handleAct(_ req: [String: Any]) -> HelperReply {
    guard AXIsProcessTrusted() else {
        return HelperReply(ok: false, data: nil, error: "Accessibility permission is required.", code: "not_allowed")
    }
    guard let kind = req["kind"] as? String else {
        return HelperReply(ok: false, data: nil, error: "Missing action kind.", code: "bad_request")
    }
    let x = (req["x"] as? NSNumber)?.doubleValue
    let y = (req["y"] as? NSNumber)?.doubleValue
    switch kind {
    case "click":
        guard let x = x, let y = y else { return HelperReply(ok: false, data: nil, error: "Missing point", code: "bad_request") }
        postMouse(.mouseMoved, x: x, y: y)
        postMouse(.leftMouseDown, x: x, y: y)
        postMouse(.leftMouseUp, x: x, y: y)
    case "double_click":
        guard let x = x, let y = y else { return HelperReply(ok: false, data: nil, error: "Missing point", code: "bad_request") }
        postMouse(.leftMouseDown, x: x, y: y, clickCount: 1)
        postMouse(.leftMouseUp, x: x, y: y, clickCount: 1)
        postMouse(.leftMouseDown, x: x, y: y, clickCount: 2)
        postMouse(.leftMouseUp, x: x, y: y, clickCount: 2)
    case "right_click":
        guard let x = x, let y = y else { return HelperReply(ok: false, data: nil, error: "Missing point", code: "bad_request") }
        postMouse(.rightMouseDown, x: x, y: y, button: .right)
        postMouse(.rightMouseUp, x: x, y: y, button: .right)
    case "hover":
        guard let x = x, let y = y else { return HelperReply(ok: false, data: nil, error: "Missing point", code: "bad_request") }
        postMouse(.mouseMoved, x: x, y: y)
    case "type", "fill":
        if let x = x, let y = y {
            postMouse(.leftMouseDown, x: x, y: y)
            postMouse(.leftMouseUp, x: x, y: y)
        }
        if let text = req["text"] as? String {
            postText(text)
        }
    case "scroll":
        let dy = Int32((req["dy"] as? NSNumber)?.intValue ?? 0)
        let dx = Int32((req["dx"] as? NSNumber)?.intValue ?? 0)
        if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
            ev.post(tap: .cghidEventTap)
        }
    case "drag":
        guard let fx = (req["fromX"] as? NSNumber)?.doubleValue,
              let fy = (req["fromY"] as? NSNumber)?.doubleValue,
              let tx = (req["toX"] as? NSNumber)?.doubleValue,
              let ty = (req["toY"] as? NSNumber)?.doubleValue else {
            return HelperReply(ok: false, data: nil, error: "Missing drag points", code: "bad_request")
        }
        postMouse(.leftMouseDown, x: fx, y: fy)
        postMouse(.leftMouseDragged, x: tx, y: ty)
        postMouse(.leftMouseUp, x: tx, y: ty)
    case "pause":
        let ms = min(10_000, max(0, (req["ms"] as? NSNumber)?.intValue ?? 200))
        Thread.sleep(forTimeInterval: Double(ms) / 1000.0)
    default:
        break
    }
    return HelperReply(ok: true, data: ["done": AnyCodable(true)], error: nil, code: nil)
}

func handleCapture(_ req: [String: Any]) -> HelperReply {
    guard CGPreflightScreenCaptureAccess() else {
        return HelperReply(ok: false, data: nil, error: "Screen Recording permission is required.", code: "not_allowed")
    }
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("talos-cap-\(UUID().uuidString).jpg")
    defer { try? FileManager.default.removeItem(at: tmp) }
    var args = ["-x", "-t", "jpg"]
    if let region = req["region"] as? [String: Any],
       let x = (region["x"] as? NSNumber)?.intValue,
       let y = (region["y"] as? NSNumber)?.intValue,
       let w = (region["width"] as? NSNumber)?.intValue,
       let h = (region["height"] as? NSNumber)?.intValue {
        args.append(contentsOf: ["-R", "\(x),\(y),\(w),\(h)"])
    }
    args.append(tmp.path)
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = args
    do {
        try proc.run()
        proc.waitUntilExit()
        guard proc.terminationStatus == 0, let bytes = try? Data(contentsOf: tmp) else {
            return HelperReply(ok: false, data: nil, error: "screencapture failed.", code: "desktop_unavailable")
        }
        let size = screenSize()
        return HelperReply(
            ok: true,
            data: [
                "data": AnyCodable(bytes.base64EncodedString()),
                "width": AnyCodable(size.width),
                "height": AnyCodable(size.height),
            ],
            error: nil,
            code: nil
        )
    } catch {
        return HelperReply(ok: false, data: nil, error: error.localizedDescription, code: "desktop_unavailable")
    }
}

func handleApps() -> HelperReply {
    let fm = FileManager.default
    let dirs = ["/Applications", "/System/Applications", NSHomeDirectory() + "/Applications"]
    var apps: [[String: Any]] = []
    var seen = Set<String>()
    for dir in dirs {
        guard let entries = try? fm.contentsOfDirectory(atPath: dir) else { continue }
        for entry in entries.sorted() where entry.hasSuffix(".app") {
            let name = String(entry.dropLast(4))
            if seen.insert(name.lowercased()).inserted {
                apps.append(["id": name, "name": name])
            }
        }
    }
    return HelperReply(ok: true, data: ["apps": AnyCodable(apps)], error: nil, code: nil)
}

while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
    guard let data = line.data(using: .utf8),
          let req = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = req["cmd"] as? String else {
        writeReply(HelperReply(ok: false, data: nil, error: "Invalid request JSON", code: "bad_request"))
        continue
    }
    switch cmd {
    case "check":
        let size = screenSize()
        writeReply(HelperReply(
            ok: true,
            data: [
                "accessibility": AnyCodable(AXIsProcessTrusted()),
                "screen": AnyCodable(CGPreflightScreenCaptureAccess()),
                "screenSize": AnyCodable(["width": size.width, "height": size.height]),
            ],
            error: nil,
            code: nil
        ))
    case "idle":
        writeReply(HelperReply(ok: true, data: ["idleSeconds": AnyCodable(idleSeconds())], error: nil, code: nil))
    case "look":
        writeReply(handleLook())
    case "act":
        writeReply(handleAct(req))
    case "capture":
        writeReply(handleCapture(req))
    case "apps":
        writeReply(handleApps())
    default:
        writeReply(HelperReply(ok: false, data: nil, error: "Unknown command \(cmd)", code: "bad_request"))
    }
}
