import AppKit
import ApplicationServices
import UniformTypeIdentifiers

struct ProbeError: Error, CustomStringConvertible { let description: String }
let identifier = "dev.quickfile.reader"
let target = "/Applications/QuickFile.app"

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}
func label(_ element: AXUIElement) -> String {
    ["AXTitle", "AXDescription", "AXValue"].compactMap { attribute(element, $0) as? String }.joined(separator: " ")
}
func tree(_ root: AXUIElement, limit: Int = 650) -> [(AXUIElement, Int)] {
    var pending = [(root, 0)]
    var flattened: [(AXUIElement, Int)] = []
    while let (element, depth) = pending.popLast(), flattened.count < limit {
        flattened.append((element, depth))
        if depth < 19, let children = attribute(element, "AXChildren") as? [AXUIElement] {
            pending.append(contentsOf: children.reversed().map { ($0, depth + 1) })
        }
    }
    return flattened
}
func dump(_ root: AXUIElement) {
    for (element, depth) in tree(root) {
        let role = attribute(element, "AXRole") as? String ?? "-"
        print(String(repeating: " ", count: depth) + role + "\t" + label(element))
    }
}
func wait<T>(_ description: String, _ block: () -> T?) throws -> T {
    let until = Date().addingTimeInterval(12)
    while Date() < until {
        if let value = block() { return value }
        RunLoop.current.run(until: Date().addingTimeInterval(0.12))
    }
    throw ProbeError(description: "Timed out waiting for " + description)
}
func appRoot() throws -> AXUIElement {
    let app = try wait("installed instance") {
        NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first { $0.bundleURL?.path == target }
    }
    _ = app.activate(options: [.activateAllWindows])
    _ = try wait("QuickFile activation") {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier ? true : nil
    }
    return AXUIElementCreateApplication(app.processIdentifier)
}
func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) throws {
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
        throw ProbeError(description: "Could not allocate keyboard events")
    }
    down.flags = flags; up.flags = flags
    down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap)
}
func waitElement(_ root: AXUIElement, _ name: String, where matches: (AXUIElement) -> Bool) throws -> AXUIElement {
    do {
        return try wait(name) { tree(root).first { matches($0.0) }?.0 }
    } catch {
        dump(root)
        throw error
    }
}
func press(_ element: AXUIElement) throws {
    let status = AXUIElementPerformAction(element, kAXPressAction as CFString)
    guard status == .success else {
        throw ProbeError(description: "AXPress failed on \(label(element)) (\(status.rawValue))")
    }
}
func click(_ element: AXUIElement) throws {
    guard let position = attribute(element, "AXPosition"), CFGetTypeID(position) == AXValueGetTypeID(),
          let extent = attribute(element, "AXSize"), CFGetTypeID(extent) == AXValueGetTypeID() else {
        throw ProbeError(description: "No clickable frame for " + label(element))
    }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(extent as! AXValue, .cgSize, &size), size.width > 0, size.height > 0 else {
        throw ProbeError(description: "No visible frame for " + label(element))
    }
    let center = CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2)
    guard let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: center, mouseButton: .left),
          let up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: center, mouseButton: .left) else {
        throw ProbeError(description: "Could not allocate a pointer click")
    }
    down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap)
}
func openSettings(_ root: AXUIElement) throws {
    let matches: (AXUIElement) -> Bool = {
        label($0).trimmingCharacters(in: .whitespaces) == "File Associations"
    }
    let tab: AXUIElement
    if let visible = tree(root).first(where: { matches($0.0) })?.0 {
        tab = visible
    } else {
        _ = try waitElement(root, "enabled reading-list search") {
            let role = attribute($0, "AXRole") as? String
            return (role == "AXTextField" || role == "AXSearchField")
                && label($0).contains("Search reading list")
                && (attribute($0, "AXEnabled") as? Bool) == true
        }
        try key(43, .maskCommand) // Command-comma
        tab = try waitElement(root, "File Associations tab", where: matches)
    }
    try press(tab)
    _ = try waitElement(root, "macOS association rows") { label($0).contains("Finder default") }
}
func selectAssociation(_ root: AXUIElement, _ ext: String) throws {
    guard let type = UTType(filenameExtension: String(ext.dropFirst())) else {
        throw ProbeError(description: "No macOS type for " + ext)
    }
    let before = NSWorkspace.shared.urlForApplication(toOpen: type)?.path
    let choose = try waitElement(root, "the \(ext) chooser") {
        let name = label($0)
        return (attribute($0, "AXRole") as? String) == "AXButton" && name.contains("Choose application…") && name.contains(ext)
    }
    try press(choose)
    let select = try waitElement(root, "the \(ext) application menu") {
        let name = label($0)
        let role = attribute($0, "AXRole") as? String
        return (role == "AXPopUpButton" || role == "AXComboBox") && name.contains("Application") && name.contains(ext)
    }
    let wasQuickFile = before == target
    try click(select)
    let popup = try waitElement(root, "applications populated in the system pop-up") {
        (attribute($0, "AXRole") as? String) == "AXMenuItem"
            && label($0).contains("QuickFile")
    }
    let menu = attribute(popup, "AXParent").map { $0 as! AXUIElement }
    let options = menu.flatMap { attribute($0, "AXChildren") as? [AXUIElement] } ?? []
    let candidate = options.first {
        let title = label($0)
        return (attribute($0, "AXRole") as? String) == "AXMenuItem"
            && (attribute($0, "AXEnabled") as? Bool) == true
            && !title.contains("Select an application")
            && (wasQuickFile ? !title.contains("QuickFile") : title.contains("QuickFile"))
    }
    if let candidate {
        try click(candidate)
    } else {
        dump(root)
        throw ProbeError(description: "No alternate application exposed for " + ext)
    }
    let apply = try waitElement(root, "enabled Apply") {
        (attribute($0, "AXRole") as? String) == "AXButton"
            && label($0).hasPrefix("Apply " + ext)
            && (attribute($0, "AXEnabled") as? Bool) == true
    }
    print("Selection for \(ext) = \(label(select))")
    try press(apply)
    // NSWorkspace may expose its confirmation in the QuickFile process.
    // Press only a recognised button if the confirmation is exposed.
    let deadline = Date().addingTimeInterval(16)
    while Date() < deadline {
        let system = NSWorkspace.shared.frontmostApplication.flatMap { front -> AXUIElement? in
            guard let bundle = front.bundleIdentifier, bundle.hasPrefix("com.apple."),
                  bundle.lowercased().contains("coreservices") || bundle.lowercased().contains("uikit") else { return nil }
            return AXUIElementCreateApplication(front.processIdentifier)
        }
        let rows = [root, system].compactMap { $0 }.flatMap { tree($0) }
        if let button = rows.first(where: { element, _ in
            guard (attribute(element, "AXRole") as? String) == "AXButton" else { return false }
            return ["Use QuickFile", "Use Preview", "Change All", "Change Default", "Change", "Continue"]
                .contains(label(element).trimmingCharacters(in: .whitespaces))
        })?.0 {
            try press(button)
        }
        let after = NSWorkspace.shared.urlForApplication(toOpen: type)?.path
        if after != nil && after != before {
            print("Finder default changed from \(before ?? "none") to \(after!)")
            dump(root)
            return
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
    dump(root)
    throw ProbeError(description: "No confirmed association readback appeared")
}

guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
    throw ProbeError(description: "Accessibility and keyboard events must be available")
}
let args = CommandLine.arguments
switch args.dropFirst().first {
case "settings":
    let root = try appRoot()
    try openSettings(root)
    dump(root)
case "bind":
    guard args.count == 3 else { throw ProbeError(description: "bind EXT") }
    let root = try appRoot()
    try openSettings(root)
    try selectAssociation(root, args[2])
case "finder":
    guard args.count == 3 else { throw ProbeError(description: "finder FILE") }
    let file = URL(fileURLWithPath: args[2])
    guard NSWorkspace.shared.urlForApplication(toOpen: file)?.path == target else {
        throw ProbeError(description: "Expected the installed QuickFile as the Finder handler")
    }
    NSWorkspace.shared.activateFileViewerSelecting([file])
    _ = try wait("Finder activation") {
        NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.finder" ? true : nil
    }
    try key(31, .maskCommand)
    _ = try wait("Finder dispatched QuickFile") {
        NSWorkspace.shared.frontmostApplication?.bundleURL?.path == target ? true : nil
    }
    print("Finder dispatched \(file.lastPathComponent) to \(target)")
default:
    throw ProbeError(description: "InstalledUI settings | bind EXT | finder FILE")
}
