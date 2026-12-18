import AppKit
import WebKit
import Foundation

@main
struct LazyLocaleProbe {
    static func main() {
        let app = NSApplication.shared; app.setActivationPolicy(.accessory)
        let controller = PreviewViewController(), window = NSWindow()
        window.contentViewController = controller; window.setContentSize(NSSize(width: 700, height: 500)); window.makeKeyAndOrderFront(nil)
        let output = URL(fileURLWithPath: CommandLine.arguments[1]), fixture = output.deletingLastPathComponent().appendingPathComponent("lazy-locale-author.md")
        try! Data("# Author 作者\n\n## Child\n\nOriginal /作者/path remains unchanged.\n".utf8).write(to: fixture)
        var ended = false
        func finish(_ failure: String?, _ observation: Any? = nil) {
            guard !ended else { return }; ended = true
            let result: [String: Any] = ["status": failure == nil ? "passed" : "failed", "failure": failure ?? NSNull(), "observation": observation ?? NSNull(), "scope": "production Swift and same QL JS assets, isolated ad-hoc signed WK app; local file-URL ar/de chunks, no installed Finder/provider or performance claim"]
            try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: output)
            controller.viewDidDisappear(); app.terminate(nil)
        }
        controller.preparePreviewOfFile(at: fixture) { error in
            guard error == nil, let web = controller.view.subviews.compactMap({ $0 as? WKWebView }).first else { finish("prepare failed: \(String(describing: error))"); return }
            let script = """
            const api=window.quickFileQuickLook, requestId=document.querySelector('.ql-run').dataset.requestId;
            const tree=document.querySelector('.ql-tree'), body=document.querySelector('.qf-md-preview');
            const text=body.textContent;
            const rows=[];
            for(const locale of ['ar','de']) {
              if(!api.updateEnvironment({requestId,systemAppearance:'light',preferredLanguages:[locale]}))throw Error('environment rejected');
              await api.ready();
              rows.push({locale,lang:document.documentElement.lang,dir:document.documentElement.dir,title:document.querySelector('.ql-outline').getAttribute('aria-label'),treeSame:tree===document.querySelector('.ql-tree'),bodySame:body===document.querySelector('.qf-md-preview'),authorSame:body.textContent===text});
            }
            return JSON.stringify({rows,assets:performance.getEntriesByType('resource').map(x=>x.name)});
            """
            web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .failure(let error): finish("locale JS failed: \(error)")
                case .success(let value):
                    guard let text = value as? String, let data = text.data(using: .utf8), let observation = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let rows = observation["rows"] as? [[String: Any]], rows.count == 2 else { finish("invalid result"); return }
                    for (index, locale) in ["ar", "de"].enumerated() {
                        let row = rows[index]
                        guard row["lang"] as? String == locale, row["dir"] as? String == (locale == "ar" ? "rtl" : "ltr"), row["treeSame"] as? Bool == true, row["bodySame"] as? Bool == true, row["authorSame"] as? Bool == true else { finish("locale/DOM mismatch", observation); return }
                    }
                    guard let assets = observation["assets"] as? [String], assets.allSatisfy({ !$0.hasPrefix("http:") && !$0.hasPrefix("https:") }) else { finish("unexpected online asset", observation); return }
                    finish(nil, observation)
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { finish("watchdog") }
        app.run()
    }
}
