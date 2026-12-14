import AppKit

@MainActor
final class Probe: NSObject, NSApplicationDelegate, @preconcurrency NSSharingServicePickerDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 140),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let anchor = NSButton(title: "QuickFile synthetic Message probe", target: nil, action: nil)
    let cases: [(name: String, items: [Any])]
    var picker: NSSharingServicePicker?
    var index = 0
    var proposed = false
    var passed = true

    init(file: URL) throws {
        let selection = "选区第一行\n    保留缩进"
        let message = "正文第一行\n正文第二行"
        let body = selection + "\n\n" + message
        guard let fileProvider = NSItemProvider(contentsOf: file) else {
            throw CocoaError(.fileReadUnknown)
        }
        let textProvider = NSItemProvider(object: body as NSString)
        cases = [
            ("file+combined-text", [file, body]),
            ("file+selection+message", [file, selection, message]),
            ("item-providers", [fileProvider, textProvider]),
        ]
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = anchor.title
        window.isReleasedWhenClosed = false
        anchor.frame = NSRect(x: 35, y: 45, width: 330, height: 36)
        window.contentView?.addSubview(anchor)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(300)) { self.next() }
    }

    func next() {
        guard index < cases.count else {
            window.close()
            NSApp.stop(nil)
            if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero,
                                             modifierFlags: [], timestamp: 0, windowNumber: 0,
                                             context: nil, subtype: 0, data1: 0, data2: 0) {
                NSApp.postEvent(wake, atStart: false)
            }
            return
        }
        let name = cases[index].name
        let picker = NSSharingServicePicker(items: cases[index].items)
        self.picker = picker
        picker.delegate = self
        proposed = false
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(1)) {
            if !self.proposed {
                self.passed = false
                print(name, "missing proposal callback")
            }
            picker.close()
            print(name, "picker closed")
            self.picker = nil
            self.index += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(150)) { self.next() }
        }
        picker.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
    }

    func sharingServicePicker(_ picker: NSSharingServicePicker,
                              sharingServicesForItems items: [Any],
                              proposedSharingServices services: [NSSharingService]) -> [NSSharingService] {
        guard picker === self.picker, index < cases.count else { return [] }
        proposed = true
        print(cases[index].name, services.map(\.title).joined(separator: " | "))
        // Record the system proposals while preventing the probe from choosing a service.
        return []
    }
}

@main
struct MessageSharePicker {
    @MainActor
    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("测试 附件.txt")
        try Data("QuickFile #85 synthetic fixture\n".utf8).write(to: file)

        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let probe = try Probe(file: file)
        app.delegate = probe
        app.run()
        if !probe.passed { throw CocoaError(.featureUnsupported) }
    }
}
