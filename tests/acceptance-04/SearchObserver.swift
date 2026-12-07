import AppKit
import ApplicationServices
import Darwin

struct Endpoint: Decodable {
    let metric: String
    let matches: [String]?
}
struct ResultsPlan: Decodable {
    let container: String
    let query: AXFieldSelector
    let completion: Completion?

    struct Completion: Decodable {
        let status: AXFieldSelector
        let terminal: String
        let count: AXFieldSelector
    }
}
struct Plan: Decodable {
    let searchField: String
    let ready: [String]
    let feedback: [String]
    let results: ResultsPlan
    let endpoints: [Endpoint]
    let timeoutMs: Int
}
struct ObserverError: Error { let message: String }

struct AXRow {
    let depth: Int
    let fields: [String]
    let text: String

    init(depth: Int, fields: [String]) {
        self.depth = depth
        self.fields = fields
        text = fields.map {
            $0.prefix(300).replacingOccurrences(of: "\n", with: "\\n").replacingOccurrences(of: "\t", with: "\\t")
        }.joined(separator: "\t")
    }

    func matches(_ expression: NSRegularExpression) -> Bool {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return expression.firstMatch(in: text, range: range)?.range == range
    }
}

struct AXFieldSelector: Decodable {
    enum Field: String, Decodable {
        case title, description, value
        var index: Int {
            switch self {
            case .title: 1
            case .description: 2
            case .value: 3
            }
        }
    }

    let role: String
    let field: Field
    let prefix: String
    let suffixes: [String]

    func values(in rows: ArraySlice<AXRow>) -> [String] {
        rows.flatMap { row -> [String] in
            guard row.fields[0] == role else { return [] }
            let value = row.fields[field.index]
            return suffixes.compactMap { suffix in
                guard value.hasPrefix(prefix), value.hasSuffix(suffix), value.count >= prefix.count + suffix.count else { return nil }
                return String(value.dropFirst(prefix.count).dropLast(suffix.count))
            }
        }
    }
}

struct Snapshot {
    let rows: [AXRow]
    let focusedSearchValue: String?
    var truncated = false
    var tree: [String] { rows.map { String(repeating: "  ", count: $0.depth) + $0.text } }

    func matches(_ expressions: [NSRegularExpression]) -> [String]? {
        let text = rows.map(\.text).joined(separator: "\n")
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        let rows = expressions.compactMap { expression in
            expression.firstMatch(in: text, range: range).flatMap { Range($0.range, in: text) }.map { String(text[$0]) }
        }
        return rows.count == expressions.count ? rows : nil
    }
}

struct ResultEndpoint {
    let container: NSRegularExpression
    let query: AXFieldSelector
    let expressions: [NSRegularExpression]
    let completion: ResultsPlan.Completion?
    let expectedCount: Int

    init(_ endpoint: Endpoint, plan: ResultsPlan, expectedCount: Int) throws {
        container = try regexes([plan.container])[0]
        query = plan.query
        self.expectedCount = expectedCount
        if endpoint.metric == "complete" {
            guard endpoint.matches == nil, let completion = plan.completion, !completion.terminal.isEmpty else {
                throw ObserverError(message: "Complete requires a scoped terminal state and result count")
            }
            expressions = []
            self.completion = completion
        } else {
            expressions = try regexes(endpoint.matches ?? [])
            completion = nil
        }
    }

    func scope(in snapshot: Snapshot) -> ArraySlice<AXRow>? {
        guard !snapshot.truncated else { return nil }
        let matches = snapshot.rows.indices.filter { snapshot.rows[$0].matches(container) }
        guard matches.count == 1, let index = matches.first else { return nil }
        let depth = snapshot.rows[index].depth
        let end = snapshot.rows.indices.dropFirst(index + 1).first { snapshot.rows[$0].depth <= depth } ?? snapshot.rows.endIndex
        return snapshot.rows[index..<end]
    }

    func matches(in scope: ArraySlice<AXRow>) -> [String]? {
        let descendants = scope.dropFirst()
        if let completion {
            let status = completion.status.values(in: descendants)
            let count = completion.count.values(in: descendants)
            guard status == [completion.terminal], count == [String(expectedCount)] else { return nil }
            return status + count
        }
        let matches = expressions.compactMap { expression in descendants.first { $0.matches(expression) }?.text }
        return matches.count == expressions.count ? matches : nil
    }
}

struct Checkpoint {
    let name: String
    let expressions: [NSRegularExpression]
    let result: ResultEndpoint?
    let expectedValue: String
    let beganWithExpectedValue: Bool
    let baselineMatches: [String]?
    private var absentAt: UInt64?

    init(_ name: String, matches: [NSRegularExpression] = [], before: Snapshot, from: String, to: String,
         result: ResultEndpoint? = nil) {
        self.name = name
        expressions = matches
        self.result = result
        expectedValue = to
        beganWithExpectedValue = before.focusedSearchValue == from && from != to
        baselineMatches = result?.scope(in: before).flatMap { result?.matches(in: $0) }
    }

    mutating func observe(_ current: Snapshot, at timestamp: UInt64) -> [String: Any]? {
        guard beganWithExpectedValue, current.focusedSearchValue == expectedValue else { return nil }
        var evidence: [String: Any] = ["focusedSearchValue": expectedValue]
        let matches: [String]?
        if let result {
            guard let scope = result.scope(in: current), result.query.values(in: scope) == [expectedValue] else { return nil }
            matches = result.matches(in: scope)
            evidence["resultContainer"] = scope.first?.text
            evidence["resultQuery"] = expectedValue
            evidence["preInputEndpointMatches"] = baselineMatches ?? []
            if let completion = result.completion {
                evidence["terminalState"] = completion.terminal
                evidence["resultCount"] = result.expectedCount
            }
        } else {
            matches = current.matches(expressions)
        }
        guard let rows = matches else {
            if baselineMatches != nil && absentAt == nil { absentAt = timestamp }
            return nil
        }
        guard baselineMatches == nil || absentAt != nil else { return nil }
        evidence["matched"] = rows
        if let absentAt { evidence["endpointAbsentObservedAtNs"] = String(absentAt) }
        return evidence
    }
}

let appPath = "/Applications/QuickFile.app"
let arguments = CommandLine.arguments
if arguments.count == 2 && arguments[1] == "self-test" {
    let plan = try JSONDecoder().decode(Plan.self, from: FileHandle.standardInput.readDataToEndOfFile())
    try testCheckpoints(plan)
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
    func focusedSearchValue() -> String? {
        guard let searchField, let focused = attribute(element, kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let node = focused as! AXUIElement
        let field = fieldAttributes.map { attribute(node, $0) as? String ?? "" }
        let identity = AXRow(depth: 0, fields: field).text
        guard field[0] == "AXSearchField" || field[0] == kAXTextFieldRole,
              searchField.firstMatch(in: identity, range: NSRange(identity.startIndex..<identity.endIndex, in: identity)) != nil
        else { return nil }
        return attribute(node, kAXValueAttribute) as? String
    }
    var rows = [AXRow]()
    var truncated = false
    let rowAttributes = fieldAttributes + [kAXValueAttribute]
    func walk(_ node: AXUIElement, depth: Int) {
        guard depth < 30, rows.count < 1000 else {
            truncated = true
            return
        }
        let fields = rowAttributes.map { attribute(node, $0) as? String ?? "" }
        rows.append(AXRow(depth: depth, fields: fields))
        for child in attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            walk(child, depth: depth + 1)
        }
    }
    let valueBefore = focusedSearchValue()
    walk(window as! AXUIElement, depth: 0)
    let valueAfter = focusedSearchValue()
    return Snapshot(rows: rows, focusedSearchValue: valueBefore == valueAfter ? valueAfter : nil, truncated: truncated)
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

func testCheckpoints(_ plan: Plan) throws {
    func row(_ depth: Int, _ role: String, _ title: String) -> AXRow {
        AXRow(depth: depth, fields: [role, title, "", ""])
    }
    let query = "qfpathsignal"
    let results = row(1, "AXGroup", "Filtered reading list")
    let queryRow = row(2, "AXStaticText", "Results for \(query)")
    let hit = row(2, "AXRow", "Path match display")
    let fullList = [row(1, "AXGroup", "Full list"), hit, row(2, "AXStaticText", "1 result")]
    let before = Snapshot(rows: fullList, focusedSearchValue: "")
    let inProgress = row(2, "AXStaticText", "Search state: Searching")
    let done = row(2, "AXStaticText", "Search state: Complete")
    let one = row(2, "AXStaticText", "1 result")
    let fiftyOne = row(2, "AXStaticText", "51 results")
    guard let firstPlan = plan.endpoints.first(where: { $0.metric == "first-path" }),
          let completePlan = plan.endpoints.first(where: { $0.metric == "complete" }) else {
        throw ObserverError(message: "Expected first-path and complete endpoints in the documented plan")
    }
    let firstEndpoint = try ResultEndpoint(firstPlan, plan: plan.results, expectedCount: 1)
    let completeEndpoint = try ResultEndpoint(completePlan, plan: plan.results, expectedCount: 1)
    var first = Checkpoint("first-path", before: before, from: "", to: query, result: firstEndpoint)
    var terminal = Checkpoint("complete", before: before, from: "", to: query, result: completeEndpoint)
    func current(_ rows: [AXRow]) -> Snapshot { Snapshot(rows: rows, focusedSearchValue: query) }

    precondition(first.observe(current([results, queryRow, inProgress] + fullList), at: 1) == nil)
    precondition(first.observe(current([results, hit, row(1, "AXGroup", "Old result status"), queryRow]), at: 1) == nil)
    precondition(first.observe(current([results, row(2, "AXStaticText", "Results for old query"), hit]), at: 2) == nil)
    precondition(first.observe(Snapshot(rows: [results, queryRow, hit], focusedSearchValue: "different input"), at: 3) == nil)
    precondition(first.observe(current([results, queryRow, hit] + [results, queryRow]), at: 4) == nil)
    precondition(first.observe(Snapshot(rows: [results, queryRow, hit], focusedSearchValue: query, truncated: true), at: 4) == nil)
    precondition(first.observe(current([results, queryRow, inProgress, hit]), at: 5)?["resultQuery"] as? String == query)
    precondition(terminal.observe(current([results, queryRow, inProgress, fiftyOne]), at: 6) == nil)
    precondition(terminal.observe(current([results, queryRow, inProgress, one]), at: 7) == nil)
    precondition(terminal.observe(current([results, queryRow, done, fiftyOne]), at: 8) == nil)
    precondition(terminal.observe(current([results, queryRow, done, fiftyOne] + fullList), at: 9) == nil)
    precondition(terminal.observe(current([results, queryRow, inProgress, done, one]), at: 10) == nil)
    precondition(terminal.observe(current([results, queryRow, one] + [row(1, "AXGroup", "Old result status"), done]), at: 11) == nil)
    let complete = terminal.observe(current([results, queryRow, done, one]), at: 12)
    precondition(complete?["resultCount"] as? Int == 1)
    precondition(complete?["terminalState"] as? String == "Complete")
    let denseEndpoint = try ResultEndpoint(completePlan, plan: plan.results, expectedCount: 51)
    var dense = Checkpoint("complete", before: before, from: "", to: query, result: denseEndpoint)
    precondition(dense.observe(current([results, queryRow, done, fiftyOne]), at: 12)?["resultCount"] as? Int == 51)

    let stale = Snapshot(rows: [results, queryRow, hit], focusedSearchValue: "")
    var transition = Checkpoint("first-path", before: stale, from: "", to: query, result: firstEndpoint)
    precondition(transition.observe(current(stale.rows), at: 13) == nil)
    precondition(transition.observe(current([results, queryRow]), at: 14) == nil)
    precondition(transition.observe(current(stale.rows), at: 15)?["endpointAbsentObservedAtNs"] as? String == "14")
    var noInputToClear = Checkpoint("clear-feedback", matches: try regexes(["1 result"]), before: before, from: query, to: "")
    precondition(noInputToClear.observe(before, at: 16) == nil)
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
                row["treeTruncated"] = current.truncated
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
    let sample = try snapshot()
    try emit(["tree": sample.tree, "truncated": sample.truncated])
} else {
    guard arguments.count == 7, let count = Int(arguments[3]), (1...100).contains(count),
          let expectedCount = Int(arguments[6]), expectedCount >= 0,
          arguments[4] == String(app.processIdentifier), arguments[5] == epoch else {
        throw ObserverError(message: "Expected SearchObserver PLAN QUERY SAMPLE_COUNT PID LAUNCH_EPOCH EXPECTED_RESULT_COUNT for the measured process")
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
    let endpoints = try plan.endpoints.map { ($0.metric, try ResultEndpoint($0, plan: plan.results, expectedCount: expectedCount)) }
    for sample in 1...count {
        let before = try snapshot(searchField: searchField)
        guard before.focusedSearchValue == "", before.matches(ready) != nil else {
            throw ObserverError(message: "Start with the empty list-search field focused and the full list ready")
        }
        let checkpoints = [Checkpoint("input-feedback", matches: feedback, before: before, from: "", to: query)]
            + endpoints.map { Checkpoint($0.0, before: before, from: "", to: query, result: $0.1) }
        let start = try key(0, text: query)
        try observe(checkpoints, searchField: searchField, start: start, timeoutMs: plan.timeoutMs, sample: sample)
        let beforeClear = try snapshot(searchField: searchField)
        let clear = try key(53)
        try observe([Checkpoint("clear-feedback", matches: ready, before: beforeClear, from: query, to: "")],
                    searchField: searchField, start: clear, timeoutMs: plan.timeoutMs, sample: sample)
    }
}
