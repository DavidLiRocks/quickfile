import AppKit
import ApplicationServices

struct Endpoint: Decodable {
    let metric: String
    let matches: [String]
}
struct Plan: Decodable {
    let ready: [String]
    let feedback: [String]
    let endpoints: [Endpoint]
    let timeoutMs: Int
}
struct ObserverError: Error { let message: String }
let appPath = "/Applications/QuickFile.app"
let arguments = CommandLine.arguments
guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
    throw ObserverError(message: "Grant Accessibility and event posting access in the disposable guest")
}
let matching = NSRunningApplication.runningApplications(withBundleIdentifier: "dev.quickfile.reader")
guard matching.count == 1, let app = matching.first,
      app.bundleURL?.resolvingSymlinksInPath().path == appPath else {
    throw ObserverError(message: "Expected one installed QuickFile instance")
}
let element = AXUIElementCreateApplication(app.processIdentifier)

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func snapshot() throws -> [String] {
    guard app.isActive else { throw ObserverError(message: "QuickFile lost foreground focus") }
    guard let window = attribute(element, kAXFocusedWindowAttribute) else {
        throw ObserverError(message: "No QuickFile focused window")
    }
    var tree = [String]()
    func walk(_ node: AXUIElement, depth: Int) {
        guard depth < 30, tree.count < 1000 else { return }
        let fields = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
                      kAXValueAttribute].map { name in
            (attribute(node, name) as? String ?? "").prefix(300)
                .replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\t", with: "\\t")
        }
        tree.append(fields.joined(separator: "\t"))
        for child in attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            walk(child, depth: depth + 1)
        }
    }
    walk(window as! AXUIElement, depth: 0)
    return tree
}

func emit(_ row: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
    print(String(decoding: data, as: UTF8.self))
    fflush(stdout)
}

func key(_ code: CGKeyCode, text: String? = nil) throws -> UInt64 {
    guard app.isActive, let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
        throw ObserverError(message: "Cannot post to the active QuickFile")
    }
    if let text {
        let units = Array(text.utf16)
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    let start = DispatchTime.now().uptimeNanoseconds
    down.postToPid(app.processIdentifier)
    up.postToPid(app.processIdentifier)
    return start
}

func regexes(_ strings: [String]) throws -> [NSRegularExpression] {
    guard !strings.isEmpty, strings.allSatisfy({ !$0.isEmpty }) else {
        throw ObserverError(message: "Every observation needs concrete AX selectors")
    }
    return try strings.map { try NSRegularExpression(pattern: $0, options: [.anchorsMatchLines]) }
}

func observe(_ checkpoints: [(String, [NSRegularExpression])], start: UInt64, timeoutMs: Int, sample: Int) throws {
    var waiting = checkpoints
    repeat {
        let tree = try snapshot()
        let observed = DispatchTime.now().uptimeNanoseconds
        let text = tree.joined(separator: "\n")
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        let expired = observed - start >= UInt64(timeoutMs) * 1_000_000
        var pending = [(String, [NSRegularExpression])]()
        for (name, expressions) in waiting {
            let matches = expressions.compactMap { expression in
                expression.firstMatch(in: text, range: range).flatMap { Range($0.range, in: text) }.map { String(text[$0]) }
            }
            if !expired && matches.count == expressions.count {
                try emit(["sample": sample, "metric": name, "status": "complete", "startNs": String(start),
                          "endNs": String(observed), "matched": matches])
            } else if expired {
                try emit(["sample": sample, "metric": name, "status": "timeout", "startNs": String(start),
                          "lastObservationNs": String(observed), "treePrefix": Array(tree.prefix(36))])
            } else {
                pending.append((name, expressions))
            }
        }
        waiting = pending
        if !waiting.isEmpty { Thread.sleep(forTimeInterval: 0.016) }
    } while !waiting.isEmpty
}

if arguments.count == 2 && arguments[1] == "inspect" {
    try emit(["tree": try snapshot()])
} else {
    guard arguments.count == 4, let count = Int(arguments[3]), (1...100).contains(count) else {
        throw ObserverError(message: "SearchObserver PLAN QUERY SAMPLE_COUNT")
    }
    let plan = try JSONDecoder().decode(Plan.self, from: Data(contentsOf: URL(fileURLWithPath: arguments[1])))
    let query = arguments[2]
    guard (500...30000).contains(plan.timeoutMs), !query.isEmpty else {
        throw ObserverError(message: "Invalid query or observation timeout")
    }
    let focus = "(?m)^AX(?:TextField|SearchField)\\t[^\\n]*\\t" + NSRegularExpression.escapedPattern(for: query) + "$"
    let ready = try regexes(plan.ready)
    let checkpoints = [("input-feedback", try regexes([focus] + plan.feedback))]
        + (try plan.endpoints.map { ($0.metric, try regexes($0.matches)) })
    for sample in 1...count {
        let before = try snapshot().joined(separator: "\n")
        let range = NSRange(before.startIndex..<before.endIndex, in: before)
        guard ready.allSatisfy({ $0.firstMatch(in: before, range: range) != nil }) else {
            throw ObserverError(message: "Start with the empty list-search field focused and the full list ready")
        }
        let start = try key(0, text: query)
        try observe(checkpoints, start: start, timeoutMs: plan.timeoutMs, sample: sample)
        let clear = try key(53)
        try observe([("clear-feedback", ready)], start: clear, timeoutMs: plan.timeoutMs, sample: sample)
    }
}
