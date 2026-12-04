import AppKit
import WebKit

// Same production controller, prepared before its host window becomes visible.
// This is WKWebView evidence; system extension dispatch is checked separately.
@main struct PreparationProbe {
    static func main() throws {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let manifest = URL(fileURLWithPath: CommandLine.arguments[1])
        let output = URL(fileURLWithPath: CommandLine.arguments[2])
        let inputs = try JSONSerialization.jsonObject(with: Data(contentsOf: manifest)) as! [[String: Any]]
        var reports = [[String: Any]](), index = 0
        var controller: PreviewViewController?, window: NSWindow?
        func finish(_ failure: String? = nil) {
            var report: [String: Any] = ["status": failure == nil ? "passed" : "failed", "scope": "production Swift controller and bundled assets in offscreen/visible WKWebView; not Finder or extension sandbox", "documents": reports]
            if let failure { report["error"] = failure }
            try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: output)
            window?.orderOut(nil); app.terminate(nil)
        }
        func next() {
            guard index < inputs.count else { finish(); return }
            let input = inputs[index], file = input["path"] as! String
            let nextController = PreviewViewController()
            let nextWindow = NSWindow(contentViewController: nextController)
            nextWindow.setContentSize(NSSize(width: 1000, height: 800))
            window?.orderOut(nil); controller = nextController; window = nextWindow
            let start = Date()
            nextController.preparePreviewOfFile(at: URL(fileURLWithPath: file)) { error in
                if let error { finish("prepare: \(file): \(error)"); return }
                let preparation = Date().timeIntervalSince(start)
                guard let web = nextController.view.subviews.first as? WKWebView else { finish("missing WKWebView"); return }
                nextWindow.makeKeyAndOrderFront(nil)
                var attempts = 0
                var renderedDiagrams = Set<Int>()
                func inspect() {
                    let script = """
                    document.querySelector('.qf-md-preview')?.dispatchEvent(new Event('wheel'));
                    document.querySelectorAll('[data-diagram-state]')[targetIndex]?.scrollIntoView({block:'center'});
                    return JSON.stringify({
                      headings:document.querySelectorAll('.qf-md-preview-content :is(h1,h2,h3,h4,h5,h6)').length,
                      tables:document.querySelectorAll('.qf-md-preview-content table').length,
                      math:document.querySelectorAll('[data-qf-math]').length,
                      mathErrors:document.querySelectorAll('.katex-error,.qf-md-math-error').length,
                      diagrams:document.querySelectorAll('[data-diagram-state=ready]').length,
                      pending:document.querySelectorAll('[data-diagram-state=pending]').length,
                      images:[...document.querySelectorAll('.qf-md-preview-content > p > img')].map(i=>({width:i.naturalWidth,height:i.naturalHeight})),
                      issues:document.querySelector('#issues ul').textContent,
                      fonts:document.fonts.status,
                      visibility:document.visibilityState,
                      scroll:document.querySelector('.qf-md-preview').scrollTop,
                      positions:[...document.querySelectorAll('[data-diagram-state]')].map(n=>({state:n.dataset.diagramState,y:n.getBoundingClientRect().y})),
                      text:document.querySelector('.qf-md-preview-content').textContent.length
                    });
                    """
                    let targetIndex = (0..<(input["diagrams"] as! Int)).first { !renderedDiagrams.contains($0) } ?? -1
                    web.callAsyncJavaScript(script, arguments: ["targetIndex": targetIndex], in: nil, in: .page) { result in
                        guard case .success(let value) = result, let text = value as? String, let data = text.data(using: .utf8), var report = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { finish("inspection: \(result)"); return }
                        attempts += 1
                        // The product deliberately releases distant decoded SVGs.
                        // Verify each diagram when visited rather than requiring
                        // all distant images to remain resident simultaneously.
                        let positions = report["positions"] as! [[String: Any]]
                        for (i, position) in positions.enumerated() where position["state"] as? String == "ready" { renderedDiagrams.insert(i) }
                        report["currentlyDecodedDiagrams"] = report["diagrams"]
                        report["diagrams"] = renderedDiagrams.count
                        let images = report["images"] as! [[String: Int]]
                        let ready = report["diagrams"] as? Int == input["diagrams"] as? Int
                            && images.count == input["images"] as? Int && images.allSatisfy { $0["width", default: 0] > 0 && $0["height", default: 0] > 0 }
                            && report["fonts"] as? String == "loaded"
                        if !ready && attempts < 100 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: inspect); return }
                        for key in ["headings", "tables", "math", "diagrams"] {
                            if report[key] as? Int != input[key] as? Int { finish("\(file): \(key): \(report)"); return }
                        }
                        guard ready, report["mathErrors"] as? Int == 0, report["issues"] as? String == "", report["text"] as? Int ?? 0 > 0 else { finish("\(file): \(report)"); return }
                        report["name"] = URL(fileURLWithPath: file).lastPathComponent; report["offscreenPreparationSeconds"] = preparation
                        reports.append(report)
                        web.evaluateJavaScript("document.querySelector('[data-qf-math],.qf-md-preview-content img')?.scrollIntoView({block:'center'})") { _, _ in
                            web.takeSnapshot(with: nil) { image, _ in
                                if let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) {
                                    try? png.write(to: output.deletingLastPathComponent().appendingPathComponent("native-\(index).png"))
                                }
                                index += 1; DispatchQueue.main.async(execute: next)
                            }
                        }
                    }
                }
                inspect()
            }
        }
        next(); app.run(); _ = controller
    }
}
