import AppKit
import ApplicationServices
import Darwin
import Foundation

struct ProbeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

let files = FileManager.default
let root = files.temporaryDirectory
    .appendingPathComponent("QuickFile-AgentDraft-\(UUID().uuidString)")
    .resolvingSymlinksInPath()
let project = root.appendingPathComponent("合成项目 & +")
let ordinary = root.appendingPathComponent("普通对话")
let original = ordinary.appendingPathComponent("原文件 + # & %.txt")
let selection = "    第一行 & +\n\n  第二行 # %"
let marker = "QF84-\(UUID().uuidString)"

func payload(_ message: String) -> String {
    "Original file (absolute path): \(original.path)\n\nSelection:\n\(selection)\n\nMessage:\n\(message) 😀"
}

func installation(_ bundleID: String) throws -> URL {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) else {
        throw ProbeError("Missing application \(bundleID)")
    }
    return app
}

func spinUntil(_ deadline: Date, _ ready: () -> Bool) -> Bool {
    while !ready() {
        guard Date() < deadline else { return false }
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    }
    return true
}

func open(_ app: URL, configuration: NSWorkspace.OpenConfiguration, link: URL? = nil) throws -> NSRunningApplication {
    var result: Result<NSRunningApplication, Error>?
    let complete: (NSRunningApplication?, Error?) -> Void = { app, error in
        DispatchQueue.main.async {
            result = app.map(Result.success) ?? .failure(error ?? ProbeError("Missing launch result"))
        }
    }
    if let link {
        NSWorkspace.shared.open([link], withApplicationAt: app, configuration: configuration, completionHandler: complete)
    } else {
        NSWorkspace.shared.openApplication(at: app, configuration: configuration, completionHandler: complete)
    }
    guard spinUntil(Date().addingTimeInterval(10), { result != nil }), let result else {
        throw ProbeError("Launch timed out")
    }
    return try result.get()
}

func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value as? T
}

func composer(in app: NSRunningApplication, message: String) -> (editable: Bool, project: Bool) {
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    var entries = attribute(ax, "AXWindows") as [AXUIElement]? ?? []
    var editable = false
    var projectSelected = false
    for _ in 0..<20_000 {
        guard let element = entries.popLast() else { break }
        if attribute(element, "AXRole") == "AXTextArea",
           let value: String = attribute(element, "AXValue"),
           value.contains(original.path), value.contains(message + " 😀"),
           value.contains("    第一行 & +"), value.contains("  第二行 # %") {
            var settable = DarwinBoolean(false)
            _ = AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable)
            editable = settable.boolValue
        }
        if let title: String = attribute(element, "AXTitle"),
           title == "Change project: \(project.lastPathComponent)" {
            projectSelected = true
        }
        entries.append(contentsOf: attribute(element, "AXChildren") as [AXUIElement]? ?? [])
        if editable && projectSelected { break }
    }
    return (editable, projectSelected)
}

func probeCodex() throws {
    guard AXIsProcessTrusted() else { throw ProbeError("Accessibility permission is required to inspect the synthetic composer") }
    let bundleID = "com.openai.codex"
    let app = try installation(bundleID)
    let config = NSWorkspace.OpenConfiguration()
    config.allowsRunningApplicationSubstitution = false
    for (index, endpoint, path) in [
        (0, "threads/new", project.path),
        (1, "threads/new", nil),
        (2, "new", nil),
        (3, "threads/new", ""),
    ] as [(Int, String, String?)] {
        let message = "\(marker)-\(index)"
        var link = URLComponents(string: "codex://\(endpoint)")!
        link.queryItems = [URLQueryItem(name: "prompt", value: payload(message))]
        if let path { link.queryItems?.append(URLQueryItem(name: "path", value: path)) }
        link.percentEncodedQuery = link.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = link.url else { throw ProbeError("Invalid synthetic deep link") }
        let running = try open(app, configuration: config, link: url)
        guard running.bundleIdentifier == bundleID else { throw ProbeError("Unexpected application") }
        var result = (editable: false, project: false)
        guard spinUntil(Date().addingTimeInterval(8), {
            result = composer(in: running, message: message)
            return result.editable
        }) else { throw ProbeError("Editable synthetic Codex composer was not observed") }
        if index == 0 && !result.project { throw ProbeError("Expected synthetic project was not selected") }
        let expectation = index == 0 ? "mapped" : (path == nil ? "omitted" : "empty")
        print("Codex \(endpoint) path=\(expectation): editable=\(result.editable), syntheticProjectSelected=\(result.project)")
    }
}

func probePi(command: [String], extensionPath: String) throws {
    guard (command + [extensionPath]).allSatisfy({
        ($0 as NSString).isAbsolutePath && files.isReadableFile(atPath: $0)
    }), files.isExecutableFile(atPath: command[0]) else { throw ProbeError("Expected absolute paths to the Pi launcher and the probe extension") }

    let bundleID = "com.mitchellh.ghostty"
    let app = try installation(bundleID)
    let home = root.appendingPathComponent("isolated-state")
    try files.createDirectory(at: home, withIntermediateDirectories: false)
    for cwd in [project, ordinary] {
        let request = root.appendingPathComponent(UUID().uuidString)
        let receipt = request.appendingPathExtension("ack")
        let draft = payload(marker)
        try Data(draft.utf8).write(to: request, options: .withoutOverwriting)
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.allowsRunningApplicationSubstitution = false
        config.arguments = [
            "--config-default-files=false", "--shell-integration=none", "--quit-after-last-window-closed=true",
            "-e", "/usr/bin/env", "-C", cwd.path,
        ] + command + [
            "--offline", "--no-approve", "--no-session", "--no-extensions", "--no-mcp", "--no-context-files", "--extension", extensionPath,
            "--quickfile-draft-probe", request.path,
        ]
        config.environment = ["HOME": home.path, "PI_CODING_AGENT_DIR": home.path, "PATH": "/usr/bin:/bin"]
        let existingPids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .map(\.processIdentifier))
        let running = try open(app, configuration: config)
        guard running.bundleIdentifier == bundleID, !existingPids.contains(running.processIdentifier) else {
            throw ProbeError("Expected a separate terminal probe instance")
        }
        defer { _ = running.forceTerminate() }
        guard spinUntil(Date().addingTimeInterval(8), { files.fileExists(atPath: receipt.path) }),
              let result = try JSONSerialization.jsonObject(with: Data(contentsOf: receipt)) as? [String: Any],
              result["exact"] as? Bool == true,
              let observedCwd = result["cwd"] as? String,
              URL(fileURLWithPath: observedCwd).resolvingSymlinksInPath().path == cwd.resolvingSymlinksInPath().path else {
            throw ProbeError("Pi editor did not acknowledge exact text and working directory")
        }
        print("Pi \(cwd == project ? "project" : "ordinary"): exactEditorContents=true, matchingCwd=true")
    }
}

func run() throws {
    let args = Array(CommandLine.arguments.dropFirst())
    guard !args.isEmpty else { throw ProbeError("Usage: AgentDraftProbe.swift codex | pi [NODE] CLI EXTENSION") }
    try files.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? files.removeItem(at: root) }
    for directory in [project, ordinary] {
        try files.createDirectory(at: directory, withIntermediateDirectories: false)
    }
    try "synthetic original v1\n".write(to: original, atomically: true, encoding: .utf8)
    switch args[0] {
    case "codex" where args.count == 1: try probeCodex()
    case "pi" where (3...4).contains(args.count):
        try probePi(command: Array(args.dropFirst().dropLast()), extensionPath: args.last!)
    default: throw ProbeError("Usage: AgentDraftProbe.swift codex | pi [NODE] CLI EXTENSION")
    }
}

do {
    try run()
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
