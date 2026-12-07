import AppKit
import WebKit

let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let csp = try String(contentsOf: root.appendingPathComponent("csp.txt"), encoding: .utf8)
let done = "quickfileProbe"

final class Probe: NSObject, WKURLSchemeHandler, WKScriptMessageHandler, WKNavigationDelegate {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        let name = url.path == "/" ? "index.html" : String(url.path.dropFirst())
        guard !name.split(separator: "/").contains(".."),
              let data = try? Data(contentsOf: root.appendingPathComponent(name)) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let mime = ["html": "text/html", "mjs": "text/javascript", "pdf": "application/pdf", "wasm": "application/wasm"][url.pathExtension] ?? "application/octet-stream"
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": mime, "Content-Security-Policy": csp, "Access-Control-Allow-Origin": "*"
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == done {
            print(message.body)
            exit(0)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        FileHandle.standardError.write(Data("navigation failed: \(error)\n".utf8))
        exit(2)
    }
}

let app = NSApplication.shared
let probe = Probe()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.setURLSchemeHandler(probe, forURLScheme: "tauri")
config.userContentController.add(probe, name: done)
let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 480, height: 400), configuration: config)
view.navigationDelegate = probe
let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
window.contentView = view
window.makeKeyAndOrderFront(nil)
view.load(URLRequest(url: URL(string: "tauri://localhost/index.html")!))
DispatchQueue.main.asyncAfter(deadline: .now() + 100) {
    FileHandle.standardError.write(Data("WebKit probe timed out\n".utf8))
    exit(3)
}
app.run()
