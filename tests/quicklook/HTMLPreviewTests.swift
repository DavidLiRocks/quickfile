import AppKit
import WebKit

private struct CheckFailed: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

@main
struct HTMLPreviewTests {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            fputs("Quick Look HTML test timed out\n", stderr)
            exit(1)
        }
        Task {
            do {
                try await check()
                print("Quick Look HTML: both extensions, inline CSS/JS and events, fragment links and isolated WebKit passed.")
                exit(0)
            } catch {
                fputs("Quick Look HTML: \(error)\n", stderr)
                exit(1)
            }
        }
        app.run()
    }

    @MainActor private static func check() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let controller = PreviewViewController()
        let window = NSWindow(contentViewController: controller)
        let fixture = """
            <!doctype html>
            <style>#preview { color: rgb(9, 42, 84); }</style>
            <h1 id="preview" style="font-weight: 400">Loading</h1>
            <button onclick="document.querySelector('h1').textContent = '已点击'">Run</button>
            <a id="local" href="#preview">Jump</a>
            <a id="external" href="https://example.invalid/another.html">Leave</a>
            <script>
              window.report = [];
              window.moduleLoaded = new Promise(resolve => window.resolveModule = resolve);
              addEventListener('securitypolicyviolation', event => report.push(event.violatedDirective + ': ' + event.blockedURI));
              addEventListener('error', event => report.push(event.message || event.target.outerHTML), true);
            </script>
            <script src="sibling.js"></script>
            <script>document.querySelector('h1').textContent = '本地预览';</script>
            <script type="module">window.resolveModule();</script>
            """
        try Data("window.siblingLoaded = true;".utf8).write(to: root.appendingPathComponent("sibling.js"))

        for ext in ["html", "HTM"] {
            let file = root.appendingPathComponent("测试.\(ext)")
            try Data(fixture.utf8).write(to: file)
            try await withCheckedThrowingContinuation { (ready: CheckedContinuation<Void, Error>) in
                controller.preparePreviewOfFile(at: file) { error in
                    if let error { ready.resume(throwing: error) }
                    else { ready.resume() }
                }
            }
            guard window.contentViewController === controller, let web = controller.view.subviews.first as? WKWebView else {
                throw CheckFailed("missing WKWebView for .\(ext)")
            }
            _ = try await web.callAsyncJavaScript("await window.moduleLoaded", arguments: [:], in: nil, contentWorld: .page)
            let report = try await web.evaluateJavaScript("""
                (() => {
                    const heading = document.querySelector('h1');
                    const before = heading.textContent;
                    document.querySelector('button').click();
                    let storageBlocked = false;
                    try { localStorage.getItem('test'); } catch (error) { storageBlocked = error.name === 'SecurityError'; }
                    const style = getComputedStyle(heading);
                    return [before, heading.textContent, style.color, style.fontWeight,
                        String(storageBlocked), typeof window.siblingLoaded, typeof window.webkit?.messageHandlers?.quickLook];
                })()
                """) as? [String]
            guard report == ["本地预览", "已点击", "rgb(9, 42, 84)", "400", "true", "undefined", "undefined"] else {
                let errors = try await web.evaluateJavaScript("JSON.stringify(window.report)")
                throw CheckFailed(".\(ext) received \(String(describing: report)); errors \(String(describing: errors))")
            }
            _ = try await web.evaluateJavaScript("document.querySelector('#local').click()")
            guard try await web.evaluateJavaScript("location.hash") as? String == "#preview" else {
                throw CheckFailed("fragment link did not stay in the document")
            }
            _ = try await web.evaluateJavaScript("document.querySelector('#external').click()")
            guard try await web.evaluateJavaScript("document.querySelector('h1').textContent") as? String == "已点击" else {
                throw CheckFailed("external navigation replaced the document")
            }
        }
    }
}
