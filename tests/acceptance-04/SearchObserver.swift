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

struct InstalledPlan: Decodable {
    let profile: String
    let controlPath: String
    let endpoints: [InstalledEndpoint]
    let timeoutMs: Int
    struct InstalledEndpoint: Decodable {
        let metric: String
        let paths: [String]?
    }
}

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

struct InstalledObservation {
    let snapshot: Snapshot
    var value: String? { snapshot.focusedSearchValue }

    var statuses: Set<String> {
        Set(snapshot.rows.flatMap { row -> [String] in
            guard ["AXStaticText", "AXApplicationStatus", "AXStatus"].contains(row.fields[0]) else { return [] }
            return row.fields.dropFirst().filter {
                $0 == "Searching…" || $0 == "No matches" || $0.hasPrefix("Results (")
            }
        })
    }

    func document(_ path: String) -> AXRow? {
        let name = URL(fileURLWithPath: path).lastPathComponent
        // QuickFile isolates each string parameter in its localized AX label.
        let localizedPrefix = "\u{2068}\(name)\u{2069}, \u{2068}\(path)\u{2069},"
        return snapshot.rows.first { row in
            row.fields[0] == "AXButton" && row.fields.dropFirst().contains {
                $0.hasPrefix(localizedPrefix) || $0.hasPrefix("\(name), \(path),") || $0 == "\(name)\n\(path)"
            }
        }
    }

    func ready(control: String) -> [String: Any]? {
        guard !snapshot.truncated, value == "", statuses.isEmpty,
              !snapshot.rows.contains(where: { $0.fields[0] == "AXButton" && $0.fields.dropFirst().contains("Clear reading list search") }),
              let control = document(control) else { return nil }
        return ["focusedSearchValue": "", "restoredControlRow": control.text]
    }

    func hit(_ endpoint: InstalledPlan.InstalledEndpoint) -> AXRow? {
        (endpoint.paths ?? []).lazy.compactMap({ document($0) }).first
    }

    private func displayCount(_ count: Int) -> String {
        count.formatted(.number.locale(Locale(identifier: "en-US")))
    }

    func partial(query: String, expectedCount: Int) -> [String: Any]? {
        let prefix = "Results (", separator = ") · Could not search ", suffix = " files fully"
        guard !snapshot.truncated, value == query, statuses.count == 1, let status = statuses.first,
              status.hasPrefix(prefix), status.hasSuffix(suffix) else { return nil }
        let counts = status.dropFirst(prefix.count).dropLast(suffix.count).components(separatedBy: separator)
        guard counts.count == 2,
              let matches = Int(counts[0].replacingOccurrences(of: ",", with: "")), matches >= 0,
              let incomplete = Int(counts[1].replacingOccurrences(of: ",", with: "")), incomplete > 0,
              counts == [displayCount(matches), displayCount(incomplete)] else { return nil }
        return ["focusedSearchValue": query, "sidebarStatus": status, "resultCount": matches,
                "incompleteFiles": incomplete, "expectedResultCount": expectedCount]
    }

    func result(_ endpoint: InstalledPlan.InstalledEndpoint, query: String, control: String,
                expectedCount: Int) -> [String: Any]? {
        guard !snapshot.truncated, value == query, statuses.count == 1, let status = statuses.first else { return nil }
        let count = displayCount(expectedCount)
        let terminal = expectedCount == 0 ? "No matches" : "Results (\(count))"
        if endpoint.metric == "input-feedback" {
            return ["focusedSearchValue": query, "sidebarStatus": status]
        }
        if endpoint.metric == "complete" {
            guard status == terminal else { return nil }
            return ["focusedSearchValue": query, "sidebarStatus": status, "resultCount": expectedCount]
        }
        guard status == "Searching…" || status == terminal, document(control) == nil, let row = hit(endpoint) else { return nil }
        return ["focusedSearchValue": query, "sidebarStatus": status, "matched": [row.text], "unmatchedControlAbsent": true]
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
if arguments.count == 2 && arguments[1] == "installed-self-test" {
    try testInstalledObservation()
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
if arguments.count == 2 && arguments[1] == "quit" {
    guard app.terminate() else { throw ObserverError(message: "QuickFile refused the quit request") }
    let deadline = Date().addingTimeInterval(30)
    while !app.isTerminated && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
    guard app.isTerminated else { throw ObserverError(message: "QuickFile did not quit normally") }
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

func key(_ code: CGKeyCode, text: String? = nil, flags: CGEventFlags = []) throws -> UInt64 {
    guard app.isActive, let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
        throw ObserverError(message: "Cannot post to the active QuickFile")
    }
    if let text {
        let units = Array(text.utf16)
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    }
    down.flags = flags
    up.flags = flags
    let start = DispatchTime.now().uptimeNanoseconds
    down.postToPid(app.processIdentifier)
    up.postToPid(app.processIdentifier)
    return start
}

func axElement(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

func isInstalledSearchField(_ field: AXUIElement) -> Bool {
    let role = attribute(field, kAXRoleAttribute) as? String ?? ""
    return ["AXTextField", "AXSearchField"].contains(role) &&
        [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute].contains {
            (attribute(field, $0) as? String)?.caseInsensitiveCompare("Search reading list") == .orderedSame
        }
}

func installedSearchField() -> AXUIElement? {
    guard app.isActive, let field = axElement(attribute(element, kAXFocusedUIElementAttribute)),
          isInstalledSearchField(field) else { return nil }
    return field
}

func installedSidebar(_ field: AXUIElement) -> AXUIElement? {
    var node = field
    for _ in 0..<24 {
        guard let parent = axElement(attribute(node, kAXParentAttribute)) else { return nil }
        if ["AXLandmarkComplementary", "AXGroup"].contains(attribute(parent, kAXRoleAttribute) as? String ?? ""),
           [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: { attribute(parent, $0) as? String == "Open documents" }) {
            return parent
        }
        node = parent
    }
    return nil
}

func installedSnapshot(field: AXUIElement, sidebar: AXUIElement, feedback: String? = nil) throws -> Snapshot {
    guard !app.isTerminated, app.isActive else { throw ObserverError(message: "QuickFile stopped or lost foreground focus") }
    func focusedValue() -> String? {
        guard let focused = attribute(element, kAXFocusedUIElementAttribute), CFEqual(focused, field) else { return nil }
        return attribute(field, kAXValueAttribute) as? String
    }
    let attributes = [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXChildrenAttribute] as CFArray
    var rows = [AXRow]()
    var truncated = false
    func read(_ node: AXUIElement, depth: Int) -> (AXRow, [AXUIElement])? {
        var raw: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(node, attributes, [], &raw) == .success,
              let values = raw as? [Any], values.count == 5 else { return nil }
        return (AXRow(depth: depth, fields: values.prefix(4).map { $0 as? String ?? "" }), values[4] as? [AXUIElement] ?? [])
    }
    func walk(_ node: AXUIElement, depth: Int, limit: Int) {
        guard depth < 24, rows.count < limit, let (row, children) = read(node, depth: depth) else { truncated = true; return }
        rows.append(row)
        for child in children { walk(child, depth: depth + 1, limit: limit) }
    }
    func feedbackRows(_ metric: String, children: [AXUIElement]) -> Bool {
        // WebKit exposes the search slot before the two reading-list sections.
        // Stop before the virtual rows, except for the first pinned row on clear.
        for (index, child) in children.enumerated() {
            guard rows.count < 24, let (row, descendants) = read(child, depth: 1) else { return false }
            if row.fields[0] != "AXHeading" {
                rows.append(row)
                for descendant in descendants { walk(descendant, depth: 2, limit: 24) }
                if truncated { return false }
                continue
            }
            guard ["Pinned reading", "Reading list"].contains(row.fields[1]) else { return false }
            if metric == "input-feedback" { return true }
            guard row.fields[1] == "Pinned reading", index + 1 < children.count,
                  let (list, items) = read(children[index + 1], depth: 1),
                  list.fields[0] == "AXList", list.fields[1] == "Pinned reading",
                  let first = items.first else { return false }
            rows.append(row)
            rows.append(list)
            walk(first, depth: 2, limit: 24)
            return !truncated
        }
        return false
    }
    let before = focusedValue()
    if let feedback {
        if let (root, children) = read(sidebar, depth: 0) {
            rows.append(root)
            truncated = !feedbackRows(feedback, children: children)
        } else {
            truncated = true
        }
    } else {
        walk(sidebar, depth: 0, limit: 600)
    }
    let after = focusedValue()
    return Snapshot(rows: rows, focusedSearchValue: before == after ? after : nil, truncated: truncated)
}

func focusInstalledSearch() throws -> AXUIElement {
    if let field = installedSearchField() { return field }
    if !app.isActive {
        app.activate()
        let deadline = Date().addingTimeInterval(3)
        while !app.isActive && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
    }
    guard app.isActive else { throw ObserverError(message: "Activate the installed QuickFile window before focusing search") }
    _ = try key(40, flags: [.maskCommand]) // K
    let deadline = Date().addingTimeInterval(8)
    repeat {
        if let field = installedSearchField() { return field }
        Thread.sleep(forTimeInterval: 0.05)
    } while Date() < deadline
    // Some runner sessions do not dispatch an app-menu shortcut posted to a PID.
    if let window = axElement(attribute(element, kAXFocusedWindowAttribute)) {
        var pending = [window]
        for _ in 0..<150 {
            guard let node = pending.popLast() else { break }
            if isInstalledSearchField(node), installedSidebar(node) != nil,
               AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
                let deadline = Date().addingTimeInterval(2)
                repeat {
                    if let field = installedSearchField() { return field }
                    Thread.sleep(forTimeInterval: 0.05)
                } while Date() < deadline
                break
            }
            pending.append(contentsOf: (attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed())
        }
    }
    throw ObserverError(message: "Cmd-K did not focus the English Search reading list field")
}

func observeInstalled(_ endpoints: [InstalledPlan.InstalledEndpoint], plan: InstalledPlan, query: String,
                      expectedCount: Int, field: AXUIElement, sidebar: AXUIElement, start: UInt64, sample: Int,
                      visibleBefore: Set<String> = []) throws {
    var pending = endpoints
    let clearing = endpoints.first?.metric == "clear-feedback"
    var observedFrame = false
    var absentAt: [String: UInt64] = [:]
    var readCount = 0
    var readTotal: UInt64 = 0
    var readMax: UInt64 = 0
    repeat {
        if let feedback = pending.first, ["input-feedback", "clear-feedback"].contains(feedback.metric) {
            let axStart = DispatchTime.now().uptimeNanoseconds
            let quick = try installedSnapshot(field: field, sidebar: sidebar, feedback: feedback.metric)
            let axEnd = DispatchTime.now().uptimeNanoseconds
            let elapsed = axEnd - axStart
            readCount += 1
            readTotal += elapsed
            readMax = max(readMax, elapsed)
            let observation = InstalledObservation(snapshot: quick)
            let evidence = clearing ? observation.ready(control: plan.controlPath)
                : observation.result(feedback, query: query, control: plan.controlPath, expectedCount: expectedCount)
            if axEnd - start < UInt64(plan.timeoutMs) * 1_000_000, let evidence {
                var row: [String: Any] = [
                    "sample": sample, "metric": feedback.metric, "startNs": String(start),
                    "endNs": String(axEnd), "status": "complete", "observerScope": "search-header-and-control",
                    "axReadNs": String(elapsed), "axFeedbackReadTotalNs": String(readTotal),
                    "axFeedbackReadMaxNs": String(readMax), "axFeedbackReadCount": readCount, "axRows": quick.rows.count,
                ]
                if sample == 1 {
                    // Preserve the wider AX witness after the endpoint timestamp.
                    let fullStart = DispatchTime.now().uptimeNanoseconds
                    let full = try installedSnapshot(field: field, sidebar: sidebar)
                    let fullNs = DispatchTime.now().uptimeNanoseconds - fullStart
                    let witness = InstalledObservation(snapshot: full)
                    let agrees = clearing ? witness.ready(control: plan.controlPath) != nil
                        : witness.result(feedback, query: query, control: plan.controlPath, expectedCount: expectedCount) != nil
                    try emit(["event": clearing ? "cleared-sidebar" : "query-sidebar", "tree": full.tree,
                              "truncated": full.truncated, "axReadNs": String(fullNs), "agreesWithFocusedRead": agrees])
                    row["fullSidebarWitnessAgrees"] = agrees
                    observedFrame = !clearing
                    if !agrees {
                        row.removeValue(forKey: "endNs")
                        row["status"] = "unverified"
                    }
                }
                try emit(row.merging(evidence) { _, value in value })
                pending.removeFirst()
                if pending.isEmpty { return }
            } else if axEnd - start < UInt64(plan.timeoutMs) * 1_000_000 {
                let waitForFocusedRead = clearing ? quick.focusedSearchValue != "" || !quick.truncated
                    : axEnd - start < 175_000_000
                if waitForFocusedRead {
                    Thread.sleep(forTimeInterval: 0.006)
                    continue
                }
            }
        }
        let axStart = DispatchTime.now().uptimeNanoseconds
        let snapshot = try installedSnapshot(field: field, sidebar: sidebar)
        let end = DispatchTime.now().uptimeNanoseconds
        let fullReadNs = end - axStart
        let current = InstalledObservation(snapshot: snapshot)
        let expired = end - start >= UInt64(plan.timeoutMs) * 1_000_000
        let partial = clearing ? nil : current.partial(query: query, expectedCount: expectedCount)
        if sample == 1 && !clearing && !observedFrame && current.value == query && !current.statuses.isEmpty {
            try emit(["event": "query-sidebar", "tree": snapshot.tree, "truncated": snapshot.truncated, "axReadNs": String(fullReadNs)])
            observedFrame = true
        }
        pending = try pending.filter { endpoint in
            if visibleBefore.contains(endpoint.metric), absentAt[endpoint.metric] == nil, !snapshot.truncated,
               current.value == query, current.statuses == ["Searching…"], current.hit(endpoint) == nil {
                absentAt[endpoint.metric] = end
            }
            var evidence = endpoint.metric == "clear-feedback" ? current.ready(control: plan.controlPath)
                : current.result(endpoint, query: query, control: plan.controlPath, expectedCount: expectedCount)
            if visibleBefore.contains(endpoint.metric) {
                if let absent = absentAt[endpoint.metric] { evidence?["endpointAbsentObservedAtNs"] = String(absent) }
                else { evidence = nil }
            }
            var row: [String: Any] = ["sample": sample, "metric": endpoint.metric, "startNs": String(start)]
            row["observerScope"] = "complete-sidebar"
            row["axReadNs"] = String(fullReadNs)
            row["axRows"] = snapshot.rows.count
            if endpoint.metric.hasSuffix("-feedback") {
                row["axFeedbackReadTotalNs"] = String(readTotal)
                row["axFeedbackReadMaxNs"] = String(readMax)
                row["axFeedbackReadCount"] = readCount
            }
            if !expired, let evidence {
                if sample == 1 && endpoint.metric == "complete" {
                    try emit(["event": "terminal-sidebar", "tree": snapshot.tree, "truncated": snapshot.truncated, "axReadNs": String(fullReadNs)])
                }
                if sample == 1 && clearing {
                    try emit(["event": "cleared-sidebar", "tree": snapshot.tree, "truncated": snapshot.truncated, "axReadNs": String(fullReadNs)])
                }
                row["status"] = "complete"
                row["endNs"] = String(end)
                try emit(row.merging(evidence) { _, value in value })
                return false
            }
            if let partial, endpoint.metric != "input-feedback" {
                if sample == 1 && endpoint.metric == "complete" {
                    try emit(["event": "partial-sidebar", "tree": snapshot.tree, "truncated": snapshot.truncated])
                }
                row["status"] = "partial"
                row["observedAtNs"] = String(end)
                try emit(row.merging(partial) { _, value in value })
                return false
            }
            if expired {
                row["status"] = "timeout"
                row["lastObservationNs"] = String(end)
                row["treeTruncated"] = snapshot.truncated
                row["sidebarStatuses"] = current.statuses.sorted()
                row["focusedSearchValue"] = current.value as Any? ?? NSNull()
                row["treePrefix"] = Array(snapshot.tree.prefix(36))
                try emit(row)
                return false
            }
            return true
        }
        if !pending.isEmpty { Thread.sleep(forTimeInterval: 0.016) }
    } while !pending.isEmpty
}

func measureInstalled(_ plan: InstalledPlan, query: String, count: Int, expectedCount: Int) throws {
    guard plan.profile == "installed-english", (500...30000).contains(plan.timeoutMs), !query.isEmpty else {
        throw ObserverError(message: "Invalid installed search plan")
    }
    let field = try focusInstalledSearch()
    guard let sidebar = installedSidebar(field) else {
        try emit(["event": "unrecognized-sidebar", "tree": try snapshot().tree])
        throw ObserverError(message: "Could not scope the focused search field to the Open documents AX ancestor")
    }
    for sample in 1...count {
        let baselineStart = DispatchTime.now().uptimeNanoseconds
        let baseline = try installedSnapshot(field: field, sidebar: sidebar)
        let baselineReadNs = DispatchTime.now().uptimeNanoseconds - baselineStart
        let before = InstalledObservation(snapshot: baseline)
        try emit(["event": "baseline-read", "sample": sample, "axReadNs": String(baselineReadNs), "axRows": baseline.rows.count])
        if sample == 1 {
            try emit(["event": "baseline-sidebar", "tree": baseline.tree, "truncated": baseline.truncated,
                      "focusedSearchValue": before.value as Any? ?? NSNull(), "sidebarStatuses": before.statuses.sorted(),
                      "controlObserved": before.document(plan.controlPath) != nil, "axReadNs": String(baselineReadNs)])
        }
        guard before.ready(control: plan.controlPath) != nil else {
            throw ObserverError(message: "Expected an empty search field, no search status, and the unfiltered control row in the sidebar")
        }
        let feedback = InstalledPlan.InstalledEndpoint(metric: "input-feedback", paths: nil)
        let visibleBefore = Set(plan.endpoints.filter { before.hit($0) != nil }.map(\.metric))
        // Start before posting. The 250 ms product debounce stays inside every result interval.
        let start = try key(0, text: query)
        try observeInstalled([feedback] + plan.endpoints, plan: plan, query: query, expectedCount: expectedCount,
                             field: field, sidebar: sidebar, start: start, sample: sample, visibleBefore: visibleBefore)
        guard let focused = attribute(element, kAXFocusedUIElementAttribute), CFEqual(focused, field),
              attribute(field, kAXValueAttribute) as? String == query else {
            throw ObserverError(message: "The search field did not receive the complete query")
        }
        let clear = InstalledPlan.InstalledEndpoint(metric: "clear-feedback", paths: nil)
        let clearStart = try key(53)
        try observeInstalled([clear], plan: plan, query: query, expectedCount: expectedCount, field: field, sidebar: sidebar,
                             start: clearStart, sample: sample)
    }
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

func testInstalledObservation() throws {
    // macOS 15.8.2, Actions 47747117725, installed-mixed path.pilot.json.
    let root = "/private/var/folders/9d/l02zfgrs7c16twd3wbpdmhkc0000gn/T/qf040-mixed-KW5w65/documents"
    let control = "\(root)/00000-e7989724/same-name.txt"
    let hit = "\(root)/00001-5af1deda/qfpathsignal/Path match display.txt"
    let query = "qfpathsignal"
    let first = InstalledPlan.InstalledEndpoint(metric: "first-path", paths: [hit])
    let complete = InstalledPlan.InstalledEndpoint(metric: "complete", paths: nil)
    func row(_ role: String, _ value: String) -> AXRow { AXRow(depth: 1, fields: [role, "", "", value]) }
    let controlLabel = "\u{2068}same-name.txt\u{2069}, \u{2068}\(control)\u{2069}, \u{2068}\u{2069}"
    let hitLabel = "\u{2068}Path match display.txt\u{2069}, \u{2068}\(hit)\u{2069}, \u{2068}\u{2069}"
    let controlRow = AXRow(depth: 3, fields: ["AXButton", controlLabel, controlLabel, ""])
    let differentControl = row("AXButton", "\u{2068}same-name.txt\u{2069}, \u{2068}\(root)/00003-b9d0aeaa/same-name.txt\u{2069}, \u{2068}\u{2069}")
    let pathWithIsolate = "\(root)/\u{2068}directory/same-name.txt"
    let isolateInPath = row("AXButton", "\u{2068}same-name.txt\u{2069}, \u{2068}\(pathWithIsolate)\u{2069}, \u{2068}\u{2069}")
    let hitRow = row("AXButton", "Path match display.txt, \(hit), ")
    let localizedHit = AXRow(depth: 3, fields: ["AXButton", hitLabel, hitLabel, ""])
    func frame(_ value: String, _ rows: [AXRow], truncated: Bool = false) -> InstalledObservation {
        InstalledObservation(snapshot: Snapshot(rows: rows, focusedSearchValue: value, truncated: truncated))
    }
    func observed(_ observation: InstalledObservation, _ endpoint: InstalledPlan.InstalledEndpoint, count: Int = 1) -> Bool {
        observation.result(endpoint, query: query, control: control, expectedCount: count) != nil
    }
    let searching = row("AXStaticText", "Searching…"), one = row("AXStaticText", "Results (1)")
    precondition(frame("", [controlRow, hitRow]).ready(control: control) != nil)
    precondition(frame("", [controlRow, row("AXButton", "Clear reading list search")]).ready(control: control) == nil)
    precondition(frame("", [differentControl, hitRow]).ready(control: control) == nil)
    precondition(frame("", [isolateInPath]).document(pathWithIsolate) != nil)
    precondition(frame("", [isolateInPath]).document("\(root)/directory/same-name.txt") == nil)
    precondition(frame("", [controlRow, one]).ready(control: control) == nil)
    precondition(frame("", [hitRow]).ready(control: control) == nil)
    precondition(!observed(frame(query, [searching, controlRow, hitRow]), first))
    precondition(!observed(frame(query, [hitRow]), first))
    precondition(!observed(frame(query, [one, hitRow], truncated: true), first))
    precondition(!observed(frame("different", [searching, hitRow]), first))
    precondition(observed(frame(query, [searching, hitRow]), first))
    precondition(observed(frame(query, [searching, localizedHit]), first))
    precondition(!observed(frame(query, [searching, one, hitRow]), complete))
    precondition(!observed(frame(query, [row("AXStaticText", "Results (51)")]), complete))
    let partial = row("AXStaticText", "Results (1) · Could not search 50 files fully")
    let partialFrame = frame(query, [partial])
    precondition(!observed(partialFrame, complete))
    let partialEvidence = partialFrame.partial(query: query, expectedCount: 51)
    precondition(partialEvidence?["resultCount"] as? Int == 1)
    precondition(partialEvidence?["incompleteFiles"] as? Int == 50)
    precondition(partialEvidence?["expectedResultCount"] as? Int == 51)
    precondition(frame("previous query", [partial]).partial(query: query, expectedCount: 51) == nil)
    precondition(frame(query, [partial, one]).partial(query: query, expectedCount: 51) == nil)
    precondition(frame(query, [partial], truncated: true).partial(query: query, expectedCount: 51) == nil)
    precondition(frame(query, [row("AXStaticText", "Results (1) · Could not search 0 files fully")])
        .partial(query: query, expectedCount: 51) == nil)
    precondition(frame(query, [row("AXStaticText", "Results (0) · Could not search 50 files fully")])
        .partial(query: query, expectedCount: 50)?["resultCount"] as? Int == 0)
    precondition(observed(frame(query, [one, hitRow]), complete))
    precondition(observed(frame(query, [row("AXStaticText", "Results (1,000)")]), complete, count: 1000))
    precondition(!observed(frame(query, [row("AXStaticText", "Results (11,000)")]), complete, count: 1000))
    precondition(observed(frame(query, [row("AXStaticText", "No matches")]), complete, count: 0))
    print("Installed search AX checks passed")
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

if arguments.count == 2 && arguments[1] == "focus" {
    _ = try focusInstalledSearch()
} else if arguments.count == 2 && arguments[1] == "inspect" {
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
    struct Profile: Decodable { let profile: String? }
    if try JSONDecoder().decode(Profile.self, from: planBytes).profile == "installed-english" {
        try measureInstalled(JSONDecoder().decode(InstalledPlan.self, from: planBytes), query: arguments[2],
                             count: count, expectedCount: expectedCount)
        exit(0)
    }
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
