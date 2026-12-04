import AppKit
import WebKit
import Foundation

@main
struct ReentrantLifecycleProbe {
    static func main() {
        let app = NSApplication.shared; app.setActivationPolicy(.accessory)
        let controller = PreviewViewController(), window = NSWindow()
        window.contentViewController = controller; window.setContentSize(NSSize(width: 700, height: 500)); window.makeKeyAndOrderFront(nil)
        let output = URL(fileURLWithPath: CommandLine.arguments[1]), root = output.deletingLastPathComponent()
        let a = root.appendingPathComponent("lifecycle-A.md"), b = root.appendingPathComponent("lifecycle-B.markdown"), c = root.appendingPathComponent("lifecycle-C.md")
        try! Data("# A\n\n## A child\n".utf8).write(to: a)
        try! Data("# B\n\n## B child\n".utf8).write(to: b)
        try! Data("# C\n".utf8).write(to: c)
        let index = controller.assetsRoot.appendingPathComponent("index.html"), originalIndex = try! Data(contentsOf: index)
        var events = [[String: Any]](), checks = [String](), callbacks = [String](), ended = false
        func views() -> [WKWebView] { controller.view.subviews.compactMap { $0 as? WKWebView } }
        func record(_ event: String) { events.append(["event": event, "webViews": views().count, "callbacks": callbacks]) }
        func finish(_ error: String? = nil) {
            guard !ended else { return }; ended = true
            try? originalIndex.write(to: index)
            let result: [String: Any] = ["status": error == nil ? "passed" : "failed", "error": error ?? NSNull(), "checks": checks, "events": events,
                "scope": "real production Swift/WK; synthetic synchronous host completion reentry; watchdog uses silent HTML in this isolated test app only; no Finder/provider/installation"]
            try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: output)
            controller.viewDidDisappear(); app.terminate(nil)
        }
        func require(_ condition: Bool, _ message: String) -> Bool { if !condition { finish(message) }; return condition }
        func body(_ heading: String, _ next: @escaping () -> Void) {
            guard require(views().count == 1, "replacement WK missing for " + heading), let web = views().first else { return }
            web.evaluateJavaScript("document.querySelector('h1')?.textContent") { value, error in
                guard require(error == nil && value as? String == heading, "stale body for " + heading) else { return }
                next()
            }
        }
        func appearance(_ next: @escaping () -> Void) {
            let name: NSAppearance.Name = controller.view.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? .aqua : .darkAqua
            let expected = name == .darkAqua ? "dark" : "light"; controller.view.appearance = NSAppearance(named: name)
            func poll(_ attempts: Int) {
                guard !ended, let web = views().first else { finish("replacement disappeared while testing environment observer"); return }
                web.evaluateJavaScript("document.documentElement.dataset.systemAppearance") { value, error in
                    if error == nil && value as? String == expected { next() }
                    else if attempts > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { poll(attempts - 1) } }
                    else { finish("replacement environment observation was stopped by old cleanup") }
                }
            }
            poll(40)
        }
        func normalClose() {
            callbacks = []
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "A-ok" : "A-error")
                guard require(error == nil, "normal close preparation") else { return }
                body("A") {
                    controller.viewDidDisappear(); record("normal-close-returned")
                    controller.viewDidDisappear(); record("normal-close-idempotent")
                    guard require(views().isEmpty && callbacks == ["A-ok"], "normal close retained WK or repeated callback") else { return }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                        guard require(views().isEmpty && callbacks == ["A-ok"], "normal close late callback/WK") else { return }
                        checks.append("normal completed close and repeated close release WK without duplicate completion")
                        finish()
                    }
                }
            }
        }
        func watchdogReentry() {
            controller.viewDidDisappear(); callbacks = []
            // This test app's static page never calls ready, so the real 20 s
            // production preparation watchdog runs. Production assets are restored
            // before the synchronous host callback prepares B.
            try! Data("<!doctype html><html><body>watchdog test page</body></html>".utf8).write(to: index)
            let started = ProcessInfo.processInfo.systemUptime
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "watchdog-A-ok" : "watchdog-A-error"); record("watchdog-A-completion")
                guard require(error != nil && views().isEmpty && ProcessInfo.processInfo.systemUptime - started >= 19.5, "watchdog did not release old WK before completion") else { return }
                try! originalIndex.write(to: index)
                controller.preparePreviewOfFile(at: b) { nextError in
                    callbacks.append(nextError == nil ? "B-ok" : "B-error"); record("watchdog-B-completion")
                    guard require(callbacks == ["watchdog-A-error", "B-ok"], "watchdog replacement callback order") else { return }
                    body("B") { checks.append("real 20-second watchdog failure completion synchronously prepares a surviving B"); normalClose() }
                }
                record("watchdog-B-reentered")
                DispatchQueue.main.async { record("watchdog-old-callback-returned"); _ = require(views().count == 1, "watchdog old continuation cleared B") }
            }
        }
        func processFailureReentry() {
            controller.viewDidDisappear(); callbacks = []
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "process-A-ok" : "process-A-error"); record("process-A-completion")
                guard require(error != nil && views().isEmpty, "process failure old WK retained at completion") else { return }
                controller.preparePreviewOfFile(at: b) { nextError in
                    callbacks.append(nextError == nil ? "B-ok" : "B-error"); record("process-B-completion")
                    guard require(callbacks == ["process-A-error", "B-ok"], "process failure callback order") else { return }
                    body("B") { checks.append("web-content-process failure completion reentry preserves B"); watchdogReentry() }
                }
                record("process-B-reentered")
            }
            guard let old = views().first else { finish("process test missing initial WK"); return }
            controller.webViewWebContentProcessDidTerminate(old)
            record("process-old-delegate-returned")
            _ = require(views().count == 1, "process old delegate cleared B")
        }
        func failureReentry() {
            controller.viewDidDisappear(); callbacks = []
            controller.preparePreviewOfFile(at: root.appendingPathComponent("missing.md")) { error in
                callbacks.append(error == nil ? "missing-A-ok" : "missing-A-error"); record("missing-A-completion")
                guard require(error != nil && views().isEmpty, "file failure old WK retained at completion") else { return }
                controller.preparePreviewOfFile(at: b) { nextError in
                    callbacks.append(nextError == nil ? "B-ok" : "B-error"); record("missing-B-completion")
                    guard require(callbacks == ["missing-A-error", "B-ok"], "file failure callback order") else { return }
                    body("B") { checks.append("file failure completion reentry preserves B"); processFailureReentry() }
                }
                record("missing-B-reentered")
                DispatchQueue.main.async { record("missing-old-callback-returned"); _ = require(views().count == 1, "file failure old continuation cleared B") }
            }
        }
        func rapidSwitch() {
            controller.viewDidDisappear(); callbacks = []
            controller.preparePreviewOfFile(at: a) { error in callbacks.append(error == nil ? "A1-ok" : "A1-cancelled") }
            controller.preparePreviewOfFile(at: b) { error in callbacks.append(error == nil ? "B-ok" : "B-cancelled") }
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "A2-ok" : "A2-error"); record("rapid-A2-completion")
                guard require(callbacks == ["A1-cancelled", "B-cancelled", "A2-ok"], "rapid switch callback order") else { return }
                body("A") { checks.append("normal A→B→A cancels each old request once and commits final A"); failureReentry() }
            }
        }
        func prepareReentry() {
            controller.viewDidDisappear(); callbacks = []
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "A-ok" : "A-cancelled"); record("prepare-A-completion")
                guard require(error != nil, "prepare test A not cancelled") else { return }
                controller.preparePreviewOfFile(at: c) { nextError in
                    callbacks.append(nextError == nil ? "C-ok" : "C-error"); record("prepare-C-completion")
                    guard require(callbacks == ["A-cancelled", "B-cancelled", "C-ok"], "reentrant prepare callback order") else { return }
                    body("C") { checks.append("new prepare cancellation reentry gives C precedence over superseded B"); rapidSwitch() }
                }
                record("prepare-C-reentered")
            }
            controller.preparePreviewOfFile(at: b) { error in callbacks.append(error == nil ? "B-ok" : "B-cancelled"); record("prepare-B-superseded") }
            record("prepare-outer-B-returned")
            _ = require(views().count == 1, "superseded prepare removed C")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 55) { finish("probe watchdog") }
        controller.preparePreviewOfFile(at: a) { error in
            callbacks.append(error == nil ? "A-ok" : "A-cancelled"); record("disappear-A-completion")
            guard require(error != nil && views().isEmpty, "close did not release old WK before completion") else { return }
            controller.preparePreviewOfFile(at: b) { nextError in
                callbacks.append(nextError == nil ? "B-ok" : "B-error"); record("disappear-B-completion")
                guard require(callbacks == ["A-cancelled", "B-ok"], "close reentry callback order") else { return }
                body("B") { appearance { checks.append("close cancellation completion reentry preserves B body and fresh environment observation"); prepareReentry() } }
            }
            record("disappear-B-reentered")
        }
        controller.viewDidDisappear(); record("old-disappear-returned")
        guard require(views().count == 1, "old close returned with no replacement WK") else { return }
        app.run()
    }
}
