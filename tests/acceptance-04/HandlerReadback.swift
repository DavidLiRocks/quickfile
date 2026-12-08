import AppKit
import UniformTypeIdentifiers

let extensions = ["md", "markdown", "pdf", "txt", "html", "json", "xml", "js", "jsx", "ts", "tsx", "css", "py", "go", "gitignore", "env"]
let rows = extensions.map { ext -> [String: Any] in
    let type = UTType(filenameExtension: ext)
    let app = type.flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }
    return ["extension": ext, "type": type?.identifier as Any? ?? NSNull(),
            "appPath": app?.path as Any? ?? NSNull(), "appID": app.flatMap { Bundle(url: $0)?.bundleIdentifier } as Any? ?? NSNull()]
}
let data = try JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
