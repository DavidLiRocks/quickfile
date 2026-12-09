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
func wait<T>(_ description: String, seconds: TimeInterval = 12, _ block: () -> T?) throws -> T {
    let until = Date().addingTimeInterval(seconds)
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
    down.post(tap: .cghidEventTap)
    RunLoop.current.run(until: Date().addingTimeInterval(0.045))
    up.post(tap: .cghidEventTap)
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
    down.post(tap: .cghidEventTap)
    RunLoop.current.run(until: Date().addingTimeInterval(0.045))
    up.post(tap: .cghidEventTap)
}
func openSettings(_ root: AXUIElement) throws {
    let matches: (AXUIElement) -> Bool = {
        role($0) == "AXRadioButton" && label($0).trimmingCharacters(in: .whitespaces) == "File Associations"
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
func role(_ element: AXUIElement) -> String? {
    attribute(element, "AXRole") as? String
}

func popupOptions(_ root: AXUIElement, matches: (AXUIElement) -> Bool) -> [AXUIElement]? {
    let windows = attribute(root, "AXWindows") as? [AXUIElement] ?? []
    for window in windows {
        for (menu, _) in tree(window) where role(menu) == "AXMenu" {
            let items = attribute(menu, "AXChildren") as? [AXUIElement] ?? []
            if items.contains(where: matches) {
                return items
            }
        }
    }
    return nil
}

func typeAhead(_ text: String) throws {
    for character in text {
        let units = Array(String(character).utf16)
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
            throw ProbeError(description: "Could not allocate a menu navigation key")
        }
        down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        up.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        RunLoop.current.run(until: Date().addingTimeInterval(0.035))
    }
}

func selectMenuItem(_ root: AXUIElement, popup: AXUIElement, appName: String, path: String,
                    selected: () -> Bool) throws {
    func matches(_ item: AXUIElement) -> Bool {
        let title = attribute(item, "AXTitle") as? String ?? label(item)
        return role(item) == "AXMenuItem" && (title == appName || title == "\(appName) · \(path)")
            && (attribute(item, "AXEnabled") as? Bool) == true
    }
    func openMenu() throws -> AXUIElement {
        if popupOptions(root, matches: matches) == nil {
            _ = AXUIElementSetAttributeValue(popup, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            try click(popup)
        }
        let items = try wait("native Select menu", seconds: 3) { popupOptions(root, matches: matches) }
        print("Visible picker menu: " + items.map { "\(label($0)) [enabled=\(attribute($0, "AXEnabled") as? Bool ?? false)]" }.joined(separator: " | "))
        guard let item = items.first(where: matches) else {
            throw ProbeError(description: "The verified app is missing from the pop-up: " + appName)
        }
        return item
    }

    for method in ["AXPress", "pointer", "keyboard"] {
        do {
            let item = try openMenu()
            switch method {
            case "AXPress": try press(item)
            case "pointer": try click(item)
            default:
                try typeAhead(appName)
                try key(36)
            }
            _ = try wait("the selected app in the closed pop-up", seconds: 1.5) { selected() ? true : nil }
            print("Selected via \(method): \(appName)")
            return
        } catch {
            print("\(method) selection did not settle: \(error)")
            if popupOptions(root, matches: matches) != nil { try key(53) }
            if selected() { return }
        }
    }
    dump(root)
    throw ProbeError(description: "Could not select " + appName)
}

func appPath(_ url: URL?) -> String? {
    url?.resolvingSymlinksInPath().standardizedFileURL.path
}

func confirmation(_ root: AXUIElement, appName: String) -> AXUIElement? {
    var roots = [root]
    if let front = NSWorkspace.shared.frontmostApplication, let id = front.bundleIdentifier,
        ["com.apple.coreservices.uiagent", "com.apple.UserNotificationCenter"].contains(id) {
        roots.append(AXUIElementCreateApplication(front.processIdentifier))
    }
    for owner in roots {
        for (element, _) in tree(owner) {
            let subrole = attribute(element, "AXSubrole") as? String
            guard role(element) == "AXSheet" || role(element) == "AXDialog"
                || subrole == "AXDialog" || subrole == "AXSystemDialog" else { continue }
            let items = tree(element)
            let body = items.map { label($0.0) }.joined(separator: " ").lowercased()
            guard body.contains("default") && body.contains(appName.lowercased()) else { continue }
            return items.first(where: { button, _ in
                guard role(button) == "AXButton" else { return false }
                let title = (attribute(button, "AXTitle") as? String ?? label(button))
                    .replacingOccurrences(of: "[“”\"]", with: "", options: .regularExpression)
                    .trimmingCharacters(in: .whitespaces)
                return title == "Use " + appName || ["Change All", "Change Default", "Change", "Continue"].contains(title)
            })?.0
        }
    }
    return nil
}

func selectAssociation(_ root: AXUIElement, _ ext: String, mode: String) throws {
    guard let type = UTType(filenameExtension: String(ext.dropFirst())) else {
        throw ProbeError(description: "No macOS type for " + ext)
    }
    let workspace = NSWorkspace.shared
    let before = appPath(workspace.urlForApplication(toOpen: type))
    let appID = mode == "quickfile" ? identifier : ext == ".pdf" ? "com.apple.Preview" : "com.apple.dt.Xcode"
    let candidates = workspace.urlsForApplications(toOpen: type).filter { Bundle(url: $0)?.bundleIdentifier == appID }
    let preferred = mode == "quickfile" ? URL(fileURLWithPath: target)
        : workspace.urlForApplication(withBundleIdentifier: appID)
    guard let selected = candidates.first(where: { appPath($0) == appPath(preferred) }) ?? candidates.first,
          let expected = appPath(selected) else {
        throw ProbeError(description: "Expected candidate is not installed for \(ext): \(appID)")
    }
    let name = FileManager.default.displayName(atPath: expected)
    if before == expected {
        print("Finder already uses \(expected) for \(ext)")
        return
    }
    func isPopup(_ element: AXUIElement) -> Bool {
        ["AXPopUpButton", "AXComboBox"].contains(role(element) ?? "")
            && [kAXTitleAttribute, kAXDescriptionAttribute].contains {
                attribute(element, $0) as? String == "Finder default " + ext
            }
    }
    func isApply(_ element: AXUIElement) -> Bool {
        role(element) == "AXButton" && label(element).hasPrefix("Apply " + ext)
            && (attribute(element, "AXEnabled") as? Bool) == true
    }
    let popup = try waitElement(root, "the enabled \(ext) Finder default menu") {
        isPopup($0) && (attribute($0, "AXEnabled") as? Bool) == true
    }
    try selectMenuItem(root, popup: popup, appName: name, path: expected) {
        tree(root).contains { isApply($0.0) }
    }
    let apply = try waitElement(root, "enabled Apply after selecting " + name, where: isApply)
    try press(apply)
    print("Applied \(ext) to \(expected)")

    var pressedConfirmation = false
    let deadline = Date().addingTimeInterval(24)
    while Date() < deadline {
        if !pressedConfirmation, let button = confirmation(root, appName: name) {
            print("Accepted macOS confirmation: " + label(button))
            try press(button)
            pressedConfirmation = true
        }
        let after = appPath(workspace.urlForApplication(toOpen: type))
        let labelOfRow = tree(root).first { row, _ in
            guard role(row) == "AXGroup", let children = attribute(row, "AXChildren") as? [AXUIElement] else { return false }
            return children.contains(where: isPopup)
        }?.0
        let settled = labelOfRow.map { row in
            tree(row).contains { label($0.0).contains("macOS confirmed the new default.") }
        } ?? false
        if after == expected && settled {
            print("Finder default changed for \(ext) from \(before ?? "none") to \(expected)")
            dump(root)
            return
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    }
    dump(root)
    if let front = workspace.frontmostApplication {
        print("Frontmost process: \(front.bundleIdentifier ?? "unknown")")
        if front.bundleIdentifier != identifier && front.bundleIdentifier?.hasPrefix("com.apple.") == true {
            dump(AXUIElementCreateApplication(front.processIdentifier))
        }
    }
    throw ProbeError(description: "No confirmation for \(ext): expected \(expected), read \(appPath(workspace.urlForApplication(toOpen: type)) ?? "none")")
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
    guard args.count == 4, [".pdf", ".json"].contains(args[2]), ["alternate", "quickfile"].contains(args[3]) else {
        throw ProbeError(description: "bind .pdf|.json alternate|quickfile")
    }
    let root = try appRoot()
    try openSettings(root)
    try selectAssociation(root, args[2], mode: args[3])
    try key(53)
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
    throw ProbeError(description: "InstalledUI settings | bind EXT MODE | finder FILE")
}
