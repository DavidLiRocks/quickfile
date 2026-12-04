import AppKit
import Quartz

// Public system panel, using the installed OS-selected preview extension. Keep
// this host active: qlmanage's debug panel can leave its WK page backgrounded.
final class SystemPreviewHost: NSObject, NSApplicationDelegate, QLPreviewPanelDataSource {
    let files: [URL]
    let output: URL
    var index = 0
    var captures = [[String: Any]]()
    init(files: [URL], output: URL) { self.files = files; self.output = output }
    func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int { 1 }
    func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> QLPreviewItem! { files[self.index] as NSURL }
    func applicationDidFinishLaunching(_ notification: Notification) { next() }
    func next() {
        let panel = QLPreviewPanel.shared()!
        guard index < files.count else {
            let report: [String: Any] = ["status": "captured", "scope": "public QLPreviewPanel in a regular application and OS-selected installed provider; screenshots require visual review; element counts are checked separately", "documents": captures]
            try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent("report.json"))
            panel.orderOut(nil); NSApplication.shared.terminate(nil); return
        }
        panel.dataSource = self; panel.reloadData(); panel.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            let screenshot = self.output.appendingPathComponent("system-\(self.index).png")
            let capture = Process(); capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            capture.arguments = ["-x", "-l", String(panel.windowNumber), screenshot.path]
            try? capture.run(); capture.waitUntilExit()
            self.captures.append(["name": self.files[self.index].lastPathComponent, "screenshot": screenshot.path, "captureExitCode": capture.terminationStatus, "visible": panel.isVisible, "key": panel.isKeyWindow])
            self.index += 1; self.next()
        }
    }
}

@main struct SystemPreviewProbe {
    static func main() throws {
        let manifest = URL(fileURLWithPath: CommandLine.arguments[1]), output = URL(fileURLWithPath: CommandLine.arguments[2])
        let files = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as! [String]
        let app = NSApplication.shared; app.setActivationPolicy(.regular)
        let host = SystemPreviewHost(files: files.map { URL(fileURLWithPath: $0) }, output: output)
        app.delegate = host; app.run()
    }
}
