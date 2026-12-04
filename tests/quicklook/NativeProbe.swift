import AppKit
import WebKit

@main
struct NativeProbe {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let controller = PreviewViewController()
        let window = NSWindow(contentViewController: controller)
        window.setContentSize(NSSize(width: 1000, height: 1300)); window.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true)
        let output = URL(fileURLWithPath: CommandLine.arguments[2])
        var ended = false
        func end(_ value: [String: Any]) {
            guard !ended else { return }; ended = true
            try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys]).write(to: output)
            app.terminate(nil)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 35) { end(["status": "failed", "error": "probe timeout"]) }
        controller.preparePreviewOfFile(at: URL(fileURLWithPath: CommandLine.arguments[1])) { error in
            if let error { end(["status": "failed", "error": String(describing: error)]); return }
            guard let web = controller.view.subviews.first as? WKWebView else { end(["status": "failed", "error": "no WKWebView"]); return }
            var attempts = 0
            func inspect() {
                web.evaluateJavaScript("(document.querySelector('[data-diagram-state=pending]')?.scrollIntoView({block:'center'}),JSON.stringify({heading:document.querySelector('h1')?.textContent,ready:document.querySelectorAll('[data-diagram-state=ready]').length,states:Array.from(document.querySelectorAll('[data-diagram-state]')).map(x=>[x.dataset.diagramState,x.textContent]),issues:document.querySelector('#issues').textContent,worker:typeof Worker,secure:window.isSecureContext,visibility:document.visibilityState}))") { value, error in
                    guard error == nil, let value = value as? String, let bytes = value.data(using: .utf8), let report = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { end(["status": "failed", "error": String(describing: error)]); return }
                    attempts += 1
                    if report["ready"] as? Int == 4 { end(["status": "passed", "scope": "same Swift controller and built assets in standalone WK host; not extension sandbox/Finder", "observed": report]) }
                    else if attempts < 40 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: inspect) }
                    else { end(["status": "failed", "observed": report]) }
                }
            }
            inspect()
        }
        app.run()
    }
}
