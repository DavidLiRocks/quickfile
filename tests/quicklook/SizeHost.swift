import AppKit
import Quartz

// Real OS-selected extension in a public embedded Quick Look view. This host
// supplies only file and content bounds; it never substitutes the renderer.
final class SizeHost: NSObject, NSApplicationDelegate {
    let file: URL, output: URL
    var window: NSWindow!, preview: QLPreviewView!
    init(file: URL, output: URL) { self.file = file; self.output = output }
    func capture(_ stage: String) {
        let screenshot = output.appendingPathComponent(stage + ".png")
        let task = Process(); task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        task.arguments = ["-x", "-l", String(window.windowNumber), screenshot.path]
        try? task.run(); task.waitUntilExit()
        let event: [String: Any] = ["stage": stage, "width": preview.bounds.width, "height": preview.bounds.height, "screenshot": screenshot.path, "captureExitCode": task.terminationStatus]
        let data = try! JSONSerialization.data(withJSONObject: event, options: [.sortedKeys])
        print(String(data: data, encoding: .utf8)!); fflush(stdout)
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 200, y: 180, width: 320, height: 600), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        preview = QLPreviewView(frame: window.contentView!.bounds, style: .normal)
        preview.autoresizingMask = [.width, .height]; window.contentView!.addSubview(preview)
        preview.previewItem = file as NSURL; window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
            self.capture("compact"); self.window.setContentSize(NSSize(width: 900, height: 300))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
            self.capture("short"); self.window.setContentSize(NSSize(width: 900, height: 700))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 9) {
            self.capture("full"); self.window.setContentSize(NSSize(width: 320, height: 600))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) {
            self.capture("compact-again"); self.preview.close(); self.window.orderOut(nil); NSApplication.shared.terminate(nil)
        }
    }
}

@main struct SizeProbe {
    static func main() {
        let app = NSApplication.shared; app.setActivationPolicy(.regular)
        let host = SizeHost(file: URL(fileURLWithPath: CommandLine.arguments[1]), output: URL(fileURLWithPath: CommandLine.arguments[2]))
        app.delegate = host; app.run()
    }
}
