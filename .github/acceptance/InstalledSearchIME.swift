import AppKit
import ApplicationServices
import Carbon
import Darwin
import Vision

struct ProbeFailure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

func emit(_ row: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: row, options: [.sortedKeys]),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line)
    fflush(stdout)
}

func property<T>(_ source: TISInputSource, _ key: CFString) -> T? {
    TISGetInputSourceProperty(source, key).flatMap { Unmanaged<AnyObject>.fromOpaque($0).takeUnretainedValue() as? T }
}

func sourceID(_ source: TISInputSource) -> String { property(source, kTISPropertyInputSourceID) ?? "" }

func describe(_ source: TISInputSource) -> [String: Any] {
    [
        "id": sourceID(source),
        "mode": property(source, kTISPropertyInputModeID) as String? ?? "",
        "name": property(source, kTISPropertyLocalizedName) as String? ?? "",
        "languages": property(source, kTISPropertyInputSourceLanguages) as [String]? ?? [],
        "enabled": property(source, kTISPropertyInputSourceIsEnabled) as Bool? ?? false,
        "enableCapable": property(source, kTISPropertyInputSourceIsEnableCapable) as Bool? ?? false,
        "selectable": property(source, kTISPropertyInputSourceIsSelectCapable) as Bool? ?? false,
    ]
}

func currentInput() -> TISInputSource? { TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() }

func inputSources(includeDisabled: Bool) -> [TISInputSource] {
    let sources = TISCreateInputSourceList(nil, includeDisabled).takeRetainedValue() as NSArray
    return sources.map { $0 as! TISInputSource }
}

func tick(_ seconds: Double) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

func ax(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func fields(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { attribute(element, $0) as? String }
}

func role(_ node: AXUIElement) -> String { attribute(node, kAXRoleAttribute) as? String ?? "" }

let commandLine = CommandLine.arguments
let expectedSource = "com.apple.inputmethod.SCIM.ITABC"
let expectedApp = "/Applications/QuickFile.app"

func requireGuest() throws {
    var buffer = [CChar](repeating: 0, count: 128)
    var size = buffer.count
    guard sysctlbyname("hw.model", &buffer, &size, nil, 0) == 0, String(cString: buffer).hasPrefix("VirtualMac") else {
        throw ProbeFailure("System input source changes require a disposable Apple Virtualization macOS guest")
    }
    var console = stat()
    guard stat("/dev/console", &console) == 0, geteuid() != 0, console.st_uid == geteuid() else {
        throw ProbeFailure("Run as the disposable guest console user")
    }
}

struct SidebarFrame {
    let milliseconds: Double
    let focusValue: String
    let selected: String?
    let marked: String?
    let statuses: [String]
    let documentPaths: [String]
    let clearButton: Bool
    let source: String

    var evidence: [String: Any] {
        ["ms": milliseconds, "value": focusValue, "selected": selected as Any? ?? NSNull(),
         "marked": marked as Any? ?? NSNull(), "statuses": statuses, "documentPaths": documentPaths,
         "clearButton": clearButton, "source": source]
    }
}

final class Probe {
    let app: NSRunningApplication
    let element: AXUIElement
    let target: String
    let control: String
    let output: String
    let start = DispatchTime.now().uptimeNanoseconds

    init(target: String, control: String, output: String) throws {
        let matches = NSRunningApplication.runningApplications(withBundleIdentifier: "dev.quickfile.reader")
        guard matches.count == 1, let app = matches.first,
              app.bundleURL?.resolvingSymlinksInPath().path == expectedApp else {
            throw ProbeFailure("Expected one instance of the installed candidate")
        }
        self.app = app
        element = AXUIElementCreateApplication(app.processIdentifier)
        self.target = target
        self.control = control
        self.output = output
    }

    func focus() -> AXUIElement? {
        guard !app.isTerminated, NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
              let node = ax(attribute(element, kAXFocusedUIElementAttribute)),
              ["AXTextField", "AXSearchField"].contains(role(node)),
              fields(node).contains("Search reading list") else { return nil }
        return node
    }

    func post(_ key: CGKeyCode, flags: CGEventFlags = [], search: Bool = true) throws {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
              !search || focus() != nil,
              !search || currentInput().map(sourceID) == expectedSource,
              let source = CGEventSource(stateID: .hidSystemState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false) else {
            throw ProbeFailure("Refused virtual key \(key) without verified input source and foreground focus")
        }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        emit(["event": "hardware-virtual-key", "keycode": key, "flags": flags.rawValue, "inputSource": currentInput().map(sourceID) ?? ""])
    }

    func prepareField() throws -> (AXUIElement, AXUIElement) {
        _ = app.activate(options: [.activateAllWindows])
        for _ in 0..<120 {
            if NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
               attribute(element, kAXFocusedWindowAttribute) != nil { break }
            tick(0.05)
        }
        if focus() == nil { try post(CGKeyCode(kVK_ANSI_F), flags: [.maskCommand, .maskShift], search: false) }
        for _ in 0..<120 {
            if let field = focus() {
                var node = field
                for _ in 0..<20 {
                    guard let parent = ax(attribute(node, kAXParentAttribute)) else { break }
                    if fields(parent).contains("Open documents") { return (field, parent) }
                    node = parent
                }
            }
            tick(0.05)
        }
        throw ProbeFailure("The installed candidate did not expose the focused English search field and sidebar")
    }

    func sample(_ field: AXUIElement, _ sidebar: AXUIElement) throws -> SidebarFrame {
        guard let focused = focus(), CFEqual(focused, field),
              let before = attribute(field, kAXValueAttribute) as? String else {
            throw ProbeFailure("Search field lost focus or its value was inaccessible")
        }
        var pending = [(sidebar, 0)]
        var visited = 0
        var statuses = Set<String>(), visible = Set<String>()
        var clear = false
        while let (node, depth) = pending.popLast() {
            visited += 1
            guard depth < 24, visited < 150 else { throw ProbeFailure("Sidebar AX scan exceeded the fixture bound") }
            switch role(node) {
            case "AXButton":
                for label in fields(node) {
                    if label == "Clear reading list search" { clear = true }
                    for path in [target, control] {
                        let name = URL(fileURLWithPath: path).lastPathComponent
                        if label.hasPrefix("\u{2068}\(name)\u{2069}, \u{2068}\(path)\u{2069},")
                            || label.hasPrefix("\(name), \(path),") { visible.insert(path) }
                    }
                }
            case "AXStaticText", "AXApplicationStatus", "AXStatus":
                statuses.formUnion(fields(node).filter { $0 == "Searching…" || $0 == "No matches" || $0.hasPrefix("Results (") })
            default: break
            }
            let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
            pending.append(contentsOf: children.reversed().map { ($0, depth + 1) })
        }
        guard let after = attribute(field, kAXValueAttribute) as? String, before == after,
              let focused = focus(), CFEqual(focused, field) else {
            throw ProbeFailure("Search field changed during the AX witness read")
        }
        return SidebarFrame(milliseconds: Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6,
            focusValue: after, selected: attribute(field, kAXSelectedTextAttribute) as? String,
            marked: attribute(field, "AXMarkedText") as? String, statuses: statuses.sorted(),
            documentPaths: visible.sorted(), clearButton: clear, source: currentInput().map(sourceID) ?? "")
    }

    func capture(_ name: String) throws -> [String] {
        let file = URL(fileURLWithPath: output).appendingPathComponent(name + ".png")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        process.arguments = ["-x", file.path]
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw ProbeFailure("Screen capture failed at \(name)") }
        let recognize = VNRecognizeTextRequest()
        recognize.recognitionLevel = .accurate
        recognize.recognitionLanguages = ["zh-Hans", "en-US"]
        try VNImageRequestHandler(url: file).perform([recognize])
        let lines = (recognize.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        emit(["event": "screenshot", "stage": name, "file": file.lastPathComponent, "ocr": lines])
        return lines
    }
}

func run() throws {
    try requireGuest()
    guard commandLine.count == 4, AXIsProcessTrusted(), CGPreflightPostEventAccess(), CGPreflightScreenCaptureAccess() else {
        throw ProbeFailure("Expected target path, control path and output directory with guest AX, CGEvent and screen capture access")
    }
    let probe = try Probe(target: commandLine[1], control: commandLine[2], output: commandLine[3])
    let (field, sidebar) = try probe.prepareField()
    let previous = currentInput()
    let sources = inputSources(includeDisabled: true)
    emit(["event": "input-sources", "current": previous.map(describe) ?? [:],
          "chinese": sources.filter { sourceID($0).contains("SCIM") }.map(describe)])
    guard sources.contains(where: { sourceID($0) == expectedSource }) else {
        throw ProbeFailure("System Simplified Pinyin input source com.apple.inputmethod.SCIM.ITABC was not enumerated")
    }
    var enabledForProbe = [TISInputSource]()
    defer {
        if let previous { emit(["event": "restore-input-source", "status": TISSelectInputSource(previous)]) }
        for source in enabledForProbe.reversed() {
            emit(["event": "disable-probe-input-source", "id": sourceID(source), "status": TISDisableInputSource(source)])
        }
    }
    func enable(_ id: String) throws -> TISInputSource {
        guard let source = inputSources(includeDisabled: true).first(where: { sourceID($0) == id }) else {
            throw ProbeFailure("Carbon did not enumerate \(id)")
        }
        if property(source, kTISPropertyInputSourceIsEnabled) == true { return source }
        let status = TISEnableInputSource(source)
        emit(["event": "enable-input-source", "id": id, "status": status])
        guard status == noErr else { throw ProbeFailure("TISEnableInputSource refused \(id) (\(status))") }
        enabledForProbe.append(source)
        for _ in 0..<50 {
            if let fresh = inputSources(includeDisabled: false).first(where: { sourceID($0) == id }),
               property(fresh, kTISPropertyInputSourceIsEnabled) == true { return fresh }
            tick(0.10)
        }
        throw ProbeFailure("Carbon did not report \(id) enabled after TISEnableInputSource")
    }

    // An input mode cannot be enabled or selected while its parent is disabled.
    _ = try enable("com.apple.inputmethod.SCIM")
    let pinyin = try enable(expectedSource)
    let selection = TISSelectInputSource(pinyin)
    emit(["event": "select-input-source", "status": selection, "requested": describe(pinyin)])
    guard selection == noErr else { throw ProbeFailure("TISSelectInputSource refused Simplified Pinyin (\(selection))") }
    for _ in 0..<40 {
        if currentInput().map(sourceID) == expectedSource { break }
        tick(0.05)
    }
    guard let selected = currentInput(), sourceID(selected) == expectedSource else {
        throw ProbeFailure("Carbon did not confirm the selected system Simplified Pinyin source")
    }
    emit(["event": "input-source-confirmed", "current": describe(selected), "pid": probe.app.processIdentifier])

    func unfiltered(_ frame: SidebarFrame) -> Bool {
        frame.source == expectedSource && frame.statuses.isEmpty && !frame.clearButton && Set(frame.documentPaths) == [probe.target, probe.control]
    }
    let baseline = try probe.sample(field, sidebar)
    emit(baseline.evidence.merging(["event": "baseline"]) { _, value in value })
    guard baseline.focusValue == "", unfiltered(baseline) else {
        throw ProbeFailure("Baseline did not contain an empty field and both fixture rows")
    }
    let baselineOCR = try probe.capture("baseline")

    for key in [kVK_ANSI_J, kVK_ANSI_I, kVK_ANSI_D, kVK_ANSI_U] {
        try probe.post(CGKeyCode(key))
        tick(0.08)
        let frame = try probe.sample(field, sidebar)
        emit(frame.evidence.merging(["event": "composition-key"]) { _, value in value })
        guard unfiltered(frame) else { throw ProbeFailure("Search feedback or list filtering was observed before IME commit") }
    }
    let beforeHold = DispatchTime.now().uptimeNanoseconds
    var held = [SidebarFrame]()
    for _ in 0..<10 {
        tick(0.07)
        let frame = try probe.sample(field, sidebar)
        held.append(frame)
        emit(frame.evidence.merging(["event": "composition-hold"]) { _, value in value })
        guard unfiltered(frame) else { throw ProbeFailure("Search started during the uncommitted composition hold") }
    }
    let holdMs = Double(DispatchTime.now().uptimeNanoseconds - beforeHold) / 1e6
    let ocr = try probe.capture("composition")
    let marked = held.contains { !($0.marked ?? "").isEmpty }
    let phonetic = held.contains { $0.focusValue.lowercased().filter { $0.isASCII && $0.isLetter } == "jidu" }
    let candidateVisible = !baselineOCR.contains { $0.contains("季度") } && ocr.contains { $0.contains("季度") }
    guard holdMs >= 500, marked || phonetic || candidateVisible else {
        throw ProbeFailure("No verifiable preedit text or Pinyin candidate appeared after the hardware virtual keys")
    }
    emit(["event": "composition-verified", "holdMs": holdMs, "markedAX": marked,
          "phoneticAX": phonetic, "candidateOnScreen": candidateVisible, "searchState": "unfiltered"])

    try probe.post(CGKeyCode(kVK_Space))
    let deadline = Date().addingTimeInterval(8)
    while Date() < deadline {
        tick(0.10)
        let frame = try probe.sample(field, sidebar)
        emit(frame.evidence.merging(["event": "commit-poll"]) { _, value in value })
        if frame.source == expectedSource, frame.focusValue == "季度", frame.statuses == ["Results (1)"],
           frame.documentPaths == [probe.target], frame.clearButton {
            _ = try probe.capture("committed")
            try probe.post(CGKeyCode(kVK_Escape))
            for _ in 0..<30 {
                tick(0.10)
                let cleared = try probe.sample(field, sidebar)
                if cleared.focusValue == "", unfiltered(cleared) {
                    emit(cleared.evidence.merging(["event": "cleared"]) { _, value in value })
                    emit(["event": "result", "status": "passed", "query": "季度", "path": probe.target])
                    return
                }
            }
            throw ProbeFailure("Escape did not restore the two fixture rows after the committed search")
        }
    }
    _ = try probe.capture("commit-failed")
    throw ProbeFailure("Space did not commit 季度 and produce exactly the intended path match")
}

do {
    try run()
} catch {
    emit(["event": "result", "status": "failed", "reason": String(describing: error)])
    exit(1)
}
