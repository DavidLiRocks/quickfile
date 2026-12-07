import AppKit
import ApplicationServices
import Darwin

struct Endpoint: Decodable {
    let metric: String
    let matches: [String]
}
struct Plan: Decodable {
    let searchField: String
    let ready: [String]
    let feedback: [String]
    let queryState: [String]
    let endpoints: [Endpoint]
    let timeoutMs: Int
}
struct ObserverError: Error { let message: String }

struct Snapshot {
    let tree: [String]
    let focusedSearchValue: String?
    private let text: String

    init(tree: [String], focusedSearchValue: String?) {
        self.tree = tree
        self.focusedSearchValue = focusedSearchValue
        text = tree.joined(separator: "\n")
    }

    func matches(_ expressions: [NSRegularExpression]) -> [String]? {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        let rows = expressions.compactMap { expression in
            expression.firstMatch(in: text, range: range).flatMap { Range($0.range, in: text) }.map { String(text[$0]) }
        }
        return rows.count == expressions.count ? rows : nil
    }
}

struct Checkpoint {
    let name: String
    let expressions: [NSRegularExpression]
    let queryState: [NSRegularExpression]
    let expectedValue: String
    let beganWithExpectedValue: Bool
    let baselineMatches: [String]?
    private var absentAt: UInt64?

    init(_ name: String, matches: [NSRegularExpression], before: Snapshot, from: String, to: String,
         queryState: [NSRegularExpression] = []) {
        self.name = name
        expressions = matches
        self.queryState = queryState
        expectedValue = to
        beganWithExpectedValue = before.focusedSearchValue == from && from != to
        baselineMatches = queryState.isEmpty ? nil : before.matches(matches)
    }

    mutating func observe(_ current: Snapshot, at timestamp: UInt64) -> [String: Any]? {
        guard beganWithExpectedValue, current.focusedSearchValue == expectedValue,
              let state = current.matches(queryState) else { return nil }
        guard let rows = current.matches(expressions) else {
            if baselineMatches != nil && absentAt == nil { absentAt = timestamp }
            return nil
        }
        guard baselineMatches == nil || absentAt != nil else { return nil }
        var evidence: [String: Any] = ["matched": rows, "focusedSearchValue": expectedValue]
        if !queryState.isEmpty {
            evidence["queryState"] = state
            evidence["preInputEndpointMatches"] = baselineMatches ?? []
            if let absentAt { evidence["endpointAbsentObservedAtNs"] = String(absentAt) }
        }
        return evidence
    }
}

let appPath = "/Applications/QuickFile.app"
let arguments = CommandLine.arguments
if arguments.count == 2 && arguments[1] == "self-test" {
    try testCheckpoints()
    exit(0)
}
var modelLength = 0
guard sysctlbyname("hw.model", nil, &modelLength, nil, 0) == 0, modelLength > 0 else {
    fputs("Cannot identify the macOS guest\n", stderr)
    exit(2)
}
var model = [CChar](repeating: 0, count: modelLength)
guard sysctlbyname("hw.model", &model, &modelLength, nil, 0) == 0, String(cString: model).hasPrefix("VirtualMac") else {
    fputs("Same-ID runtime actions require a disposable Apple Virtualization macOS guest\n", stderr)
    exit(2)
}
let matching = NSRunningApplication.runningApplications(withBundleIdentifier: "dev.quickfile.reader")
guard matching.count == 1, let app = matching.first,
      app.bundleURL?.resolvingSymlinksInPath().path == appPath,
      let launchDate = app.launchDate, let executable = app.executableURL?.resolvingSymlinksInPath().path else {
    throw ObserverError(message: "Expected one installed QuickFile instance")
}
let epoch = String(launchDate.timeIntervalSince1970)
if arguments.count == 2 && arguments[1] == "identify" {
    try emit(["pid": Int(app.processIdentifier), "launchEpoch": epoch, "executable": executable])
    exit(0)
}
guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
    throw ObserverError(message: "Grant Accessibility and event posting access in the disposable guest")
}
let element = AXUIElementCreateApplication(app.processIdentifier)

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func snapshot(searchField: NSRegularExpression? = nil) throws -> Snapshot {
    guard !app.isTerminated, app.isActive else { throw ObserverError(message: "QuickFile stopped or lost foreground focus") }
    guard let window = attribute(element, kAXFocusedWindowAttribute) else {
        throw ObserverError(message: "No QuickFile focused window")
    }
    let fieldAttributes = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute]
    func fields(_ node: AXUIElement, attributes: [String]) -> [String] {
        attributes.map { name in
            (attribute(node, name) as? String ?? "").prefix(300)
                .replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\t", with: "\\t")
        }
    }
    func focusedSearchValue() -> String? {
        guard let searchField, let focused = attribute(element, kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let node = focused as! AXUIElement
        let field = fields(node, attributes: fieldAttributes)
        let identity = field.joined(separator: "\t")
        guard field[0] == "AXSearchField" || field[0] == kAXTextFieldRole,
              searchField.firstMatch(in: identity, range: NSRange(identity.startIndex..<identity.endIndex, in: identity)) != nil
        else { return nil }
        return attribute(node, kAXValueAttribute) as? String
    }
    var tree = [String]()
    let rowAttributes = fieldAttributes + [kAXValueAttribute]
    func walk(_ node: AXUIElement, depth: Int) {
        guard depth < 30, tree.count < 1000 else { return }
        tree.append(fields(node, attributes: rowAttributes).joined(separator: "\t"))
        for child in attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            walk(child, depth: depth + 1)
        }
    }
    let valueBefore = focusedSearchValue()
    walk(window as! AXUIElement, depth: 0)
    let valueAfter = focusedSearchValue()
    return Snapshot(tree: tree, focusedSearchValue: valueBefore == valueAfter ? valueAfter : nil)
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

func testCheckpoints() throws {
    let query = "qfpathsignal"
    let active = ["Searching the reading list"]
    let result = ["Path match display"]
    let done = ["1 result"]
    let before = Snapshot(tree: result + done, focusedSearchValue: "")
    let queryState = try regexes(active)
    let resultSelectors = try regexes(result)
    let doneSelectors = try regexes(done)
    var first = Checkpoint("first-path", matches: resultSelectors, before: before, from: "", to: query, queryState: queryState)
    var terminal = Checkpoint("complete", matches: doneSelectors, before: before, from: "", to: query, queryState: queryState)
    precondition(first.observe(Snapshot(tree: active, focusedSearchValue: "other search"), at: 1) == nil)
    precondition(first.observe(Snapshot(tree: [], focusedSearchValue: query), at: 2) == nil)
    let stale = Snapshot(tree: active + result + done, focusedSearchValue: query)
    precondition(first.observe(stale, at: 3) == nil)
    precondition(terminal.observe(stale, at: 3) == nil)
    let empty = Snapshot(tree: active, focusedSearchValue: query)
    precondition(first.observe(empty, at: 4) == nil)
    precondition(terminal.observe(empty, at: 4) == nil)
    let fresh = first.observe(stale, at: 5)
    precondition(fresh?["preInputEndpointMatches"] as? [String] == result)
    precondition(fresh?["endpointAbsentObservedAtNs"] as? String == "4")
    precondition(terminal.observe(stale, at: 5)?["endpointAbsentObservedAtNs"] as? String == "4")

    var newResult = Checkpoint("first-path", matches: resultSelectors,
                               before: Snapshot(tree: [], focusedSearchValue: ""), from: "", to: query, queryState: queryState)
    precondition(newResult.observe(Snapshot(tree: active + result, focusedSearchValue: nil), at: 6) == nil)
    precondition(newResult.observe(stale, at: 7)?["preInputEndpointMatches"] as? [String] == [])

    var noInputToClear = Checkpoint("clear-feedback", matches: doneSelectors, before: before, from: query, to: "")
    precondition(noInputToClear.observe(before, at: 8) == nil)
    print("Search endpoint transition checks passed")
}

func observe(_ checkpoints: [Checkpoint], searchField: NSRegularExpression, start: UInt64, timeoutMs: Int, sample: Int) throws {
    var waiting = checkpoints
    repeat {
        let current = try snapshot(searchField: searchField)
        let observed = DispatchTime.now().uptimeNanoseconds
        let expired = observed - start >= UInt64(timeoutMs) * 1_000_000
        var pending = [Checkpoint]()
        for var checkpoint in waiting {
            var row: [String: Any] = ["sample": sample, "metric": checkpoint.name, "startNs": String(start)]
            if !expired, let evidence = checkpoint.observe(current, at: observed) {
                row["status"] = "complete"
                row["endNs"] = String(observed)
                try emit(row.merging(evidence) { _, value in value })
            } else if expired {
                row["status"] = "timeout"
                row["lastObservationNs"] = String(observed)
                row["focusedSearchValue"] = current.focusedSearchValue as Any? ?? NSNull()
                row["treePrefix"] = Array(current.tree.prefix(36))
                try emit(row)
            } else {
                pending.append(checkpoint)
            }
        }
        waiting = pending
        if !waiting.isEmpty { Thread.sleep(forTimeInterval: 0.016) }
    } while !waiting.isEmpty
}

if arguments.count == 2 && arguments[1] == "inspect" {
    try emit(["tree": try snapshot().tree])
} else {
    guard arguments.count == 6, let count = Int(arguments[3]), (1...100).contains(count),
          arguments[4] == String(app.processIdentifier), arguments[5] == epoch else {
        throw ObserverError(message: "Expected SearchObserver PLAN QUERY SAMPLE_COUNT PID LAUNCH_EPOCH for the measured process")
    }
    let planBytes = arguments[1] == "-" ? FileHandle.standardInput.readDataToEndOfFile()
        : try Data(contentsOf: URL(fileURLWithPath: arguments[1]))
    let plan = try JSONDecoder().decode(Plan.self, from: planBytes)
    let query = arguments[2]
    guard (500...30000).contains(plan.timeoutMs), !query.isEmpty else {
        throw ObserverError(message: "Invalid query or observation timeout")
    }
    let searchField = try regexes([plan.searchField])[0]
    let ready = try regexes(plan.ready)
    let feedback = try regexes(plan.feedback)
    let queryState = try regexes(plan.queryState)
    let endpoints = try plan.endpoints.map { ($0.metric, try regexes($0.matches)) }
    for sample in 1...count {
        let before = try snapshot(searchField: searchField)
        guard before.focusedSearchValue == "", before.matches(ready) != nil, before.matches(queryState) == nil else {
            throw ObserverError(message: "Start with the empty list-search field focused, the full list ready and query state absent")
        }
        let checkpoints = [Checkpoint("input-feedback", matches: feedback, before: before, from: "", to: query)]
            + endpoints.map { Checkpoint($0.0, matches: $0.1, before: before, from: "", to: query, queryState: queryState) }
        let start = try key(0, text: query)
        try observe(checkpoints, searchField: searchField, start: start, timeoutMs: plan.timeoutMs, sample: sample)
        let beforeClear = try snapshot(searchField: searchField)
        let clear = try key(53)
        try observe([Checkpoint("clear-feedback", matches: ready, before: beforeClear, from: query, to: "")],
                    searchField: searchField, start: clear, timeoutMs: plan.timeoutMs, sample: sample)
    }
}
