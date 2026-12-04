import AppKit
import WebKit
import Foundation

@main
struct NativeProbe {
    static func main() {
        let app = NSApplication.shared; app.setActivationPolicy(.accessory)
        let controller = PreviewViewController(), window = NSWindow()
        window.contentViewController = controller; window.setContentSize(NSSize(width: 900, height: 700)); window.makeKeyAndOrderFront(nil)
        let fixture = URL(fileURLWithPath: CommandLine.arguments[1]), output = URL(fileURLWithPath: CommandLine.arguments[2])
        var ended = false, diagrams = [[String: Any]](), checks = [String]()
        func end(_ status: String, _ error: String? = nil) {
            guard !ended else { return }; ended = true
            let result: [String: Any] = ["status": status, "error": error ?? NSNull(), "checks": checks, "diagrams": diagrams,
                "scope": "same production Swift controller/bridge/assets and real WebKit/offline engines in isolated standalone app; not Finder/provider/sandbox/physical input"]
            try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: output)
            controller.viewDidDisappear(); app.terminate(nil)
        }
        func web() -> WKWebView? { controller.view.subviews.first as? WKWebView }
        func evaluate(_ script: String, _ next: @escaping (Any) -> Void) {
            guard let web = web() else { end("failed", "missing web"); return }
            web.evaluateJavaScript(script) { value, error in
                guard error == nil, let value else { end("failed", String(describing: error)); return }; next(value)
            }
        }
        func poll(_ script: String, attempts: Int = 80, _ next: @escaping (Any) -> Void) {
            guard !ended else { return }
            evaluate(script) { value in
                if let bool = value as? Bool, !bool {
                    guard attempts > 0 else { end("failed", "poll timeout: " + script); return }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { poll(script, attempts: attempts - 1, next) }
                } else { next(value) }
            }
        }
        func switchRace() {
            let root = output.deletingLastPathComponent(), a = root.appendingPathComponent("A.md"), b = root.appendingPathComponent("B.markdown")
            do { try Data("# A\n\n## A child\n".utf8).write(to: a); try Data("# B\n".utf8).write(to: b) } catch { end("failed", "fixture write"); return }
            var callbacks = [String]()
            controller.preparePreviewOfFile(at: a) { error in callbacks.append(error == nil ? "A1-ok" : "A1-cancel") }
            controller.preparePreviewOfFile(at: b) { error in callbacks.append(error == nil ? "B-ok" : "B-cancel") }
            controller.preparePreviewOfFile(at: a) { error in
                callbacks.append(error == nil ? "A2-ok" : "A2-failed")
                guard callbacks == ["A1-cancel", "B-cancel", "A2-ok"] else { end("failed", "race callbacks: \(callbacks)"); return }
                evaluate("document.querySelector('h1').textContent === 'A' && document.querySelectorAll('[role=treeitem]').length === 2") { value in
                    guard value as? Bool == true else { end("failed", "race stale body/tree"); return }
                    checks.append("Swift A→B→A cancels old completions exactly once; final body/tree is A")
                    end("passed")
                }
            }
        }
        func environment() {
            controller.view.appearance = NSAppearance(named: .darkAqua)
            poll("document.documentElement.dataset.systemAppearance === 'dark'") { _ in
                checks.append("native effectiveAppearance observation updates current request without reload")
                evaluate("window.quickFileQuickLook.updateEnvironment({requestId:'00000000-0000-4000-8000-000000000001',systemAppearance:'light',preferredLanguages:['en-US']}) === false") { value in
                    guard value as? Bool == true else { end("failed", "stale environment accepted"); return }
                    checks.append("stale environment request rejected")
                    let missing = output.deletingLastPathComponent().appendingPathComponent("missing-file.md")
                    controller.preparePreviewOfFile(at: missing) { error in
                        guard error != nil, controller.view.subviews.compactMap({ $0 as? WKWebView }).isEmpty else { end("failed", "failed preparation retained web resources"); return }
                        checks.append("failed preparation immediately detaches and releases WebView")
                        switchRace()
                    }
                }
            }
        }
        func inspect(_ index: Int) {
            if index == 3 { environment(); return }
            evaluate("(document.querySelectorAll('[data-diagram-state]')[\(index)].scrollIntoView({block:'center'}),true)") { _ in
                poll("document.querySelectorAll('[data-diagram-state]')[\(index)].dataset.diagramState === 'ready'") { _ in
                    evaluate("JSON.stringify((()=>{const block=document.querySelectorAll('[data-diagram-state]')[\(index)],img=block.querySelector('.qf-diagram-surface img');return {index:\(index+1),state:block.dataset.diagramState,width:img?.naturalWidth,height:img?.naturalHeight,complete:img?.complete,issues:document.querySelector('#issues').hidden}})())") { value in
                        guard let text = value as? String, let data = text.data(using: .utf8), let row = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                              row["complete"] as? Bool == true, row["issues"] as? Bool == true, (row["width"] as? Int ?? 0) > 100, (row["height"] as? Int ?? 0) > 100 else { end("failed", "diagram decode/diagnostics \(value)"); return }
                        diagrams.append(row)
                        inspect(index + 1)
                    }
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 100) { end("failed", "native probe watchdog") }
        controller.preparePreviewOfFile(at: fixture) { error in
            guard error == nil else { end("failed", "prepare: \(String(describing: error))"); return }
            checks.append("real native bridge ready/rendered completion; main app not required")
            evaluate("document.querySelectorAll('.qf-md-preview-content :is(h1,h2,h3,h4,h5,h6)').length === 13 && document.querySelectorAll('[role=treeitem]').length > 0 && document.querySelectorAll('[data-diagram-state]').length === 3") { value in
                guard value as? Bool == true else { end("failed", "ChatKit headings/outline/diagrams"); return }
                checks.append("unchanged ChatKit original: 13 headings and shared outline")
                inspect(0)
            }
        }
        app.run()
    }
}
