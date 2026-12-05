import Darwin
import Foundation

@main
struct FileTests {
    static func main() throws {
        let arguments = CommandLine.arguments.dropFirst()
        let scratch = arguments.first.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
        let reproduction = arguments.dropFirst().first.map { URL(fileURLWithPath: $0, isDirectory: true) }
        let root = scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let doc = root.appendingPathComponent("sample.md")
        func expectDenied(_ action: () throws -> Any) {
            do { _ = try action(); fatalError("unexpected acceptance") } catch { }
        }
        try Data("# 中文\n".utf8).write(to: doc)
        let decoded = try PreviewFiles.text(doc); precondition(decoded == "# 中文\n")
        try Data([0xff, 0xfe]).write(to: doc); expectDenied { try PreviewFiles.text(doc) }
        try Data([65, 0, 66]).write(to: doc); expectDenied { try PreviewFiles.text(doc) }
        try Data(repeating: 65, count: 5 * 1024 * 1024 + 1).write(to: doc); expectDenied { try PreviewFiles.text(doc) }
        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aT0AAAAASUVORK5CYII=")!
        try png.write(to: root.appendingPathComponent("中文 image.png"))
        let image = try PreviewFiles.image("%E4%B8%AD%E6%96%87%20image.png", document: doc); precondition(image.hasPrefix("data:image/png;base64,"))
        for reference in ["../escape.png", "%2e%2e/escape.png", "/etc/passwd", "file:///etc/passwd", "https://example.com/a.png", "//example.com/a.png", "a\\b.png", "%00.png"] {
            expectDenied { try PreviewFiles.image(reference, document: doc) }
        }
        let outside = root.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".png")
        try png.write(to: outside); defer { try? FileManager.default.removeItem(at: outside) }
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("outside.png"), withDestinationURL: outside)
        expectDenied { try PreviewFiles.image("outside.png", document: doc) }
        expectDenied { try PreviewFiles.text(root) }

        let reference = "assets/brand/logo.png"
        let readme = root.appendingPathComponent("README.md")
        let nextReadme = root.appendingPathComponent("next.md")
        let logo = root.appendingPathComponent(reference)
        let brand = logo.deletingLastPathComponent()
        let readmeData = try reproduction.map { try Data(contentsOf: $0.appendingPathComponent("README.md")) }
            ?? Data("<img src=\"assets/brand/logo.png\" alt=\"QuickFile\">".utf8)
        let logoData = try reproduction.map { try Data(contentsOf: $0.appendingPathComponent(reference)) } ?? png
        try readmeData.write(to: readme)
        try readmeData.write(to: nextReadme)
        let markdown = try PreviewFiles.text(readme)
        precondition(markdown.contains("src=\"\(reference)\""))
        try FileManager.default.createDirectory(at: brand, withIntermediateDirectories: true)
        try logoData.write(to: logo)
        try Data("invalid image".utf8).write(to: brand.appendingPathComponent("invalid.png"))
        try FileManager.default.createSymbolicLink(at: brand.appendingPathComponent("escape.png"), withDestinationURL: outside)
        try FileManager.default.createSymbolicLink(at: brand.appendingPathComponent("other-folder"),
                                                   withDestinationURL: root.deletingLastPathComponent())
        try FileManager.default.createSymbolicLink(at: brand.appendingPathComponent("other-image.png"),
                                                   withDestinationURL: root.appendingPathComponent("中文 image.png"))

        // Searchable ancestors with directory reads denied model a file-only grant.
        // Opening the explicitly selected child can succeed without opening that ancestor.
        let original = chmod(root.path, 0o100)
        precondition(original == 0)
        defer { _ = chmod(root.path, 0o700) }
        var session = PreviewImageSession(requestId: "first", document: readme)
        precondition(session.read(reference).payload == ["requestId": "first", "status": "accessDenied"])
        precondition(session.authorize(requestId: "first", selection: nil) == .cancelled)
        precondition(session.read(reference).status == .accessDenied)
        let unrelated = root.deletingLastPathComponent().appendingPathComponent(root.lastPathComponent + "-other")
        try FileManager.default.createDirectory(at: unrelated, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: unrelated) }
        precondition(session.authorize(requestId: "first", selection: unrelated) == .rejected)
        precondition(session.read(reference).status == .accessDenied)

        let unauthorizedRead = session
        precondition(session.authorize(requestId: "first", selection: brand) == .granted)
        precondition(unauthorizedRead.read(reference).status == .stale)
        precondition(session.read(reference).payload == [
            "requestId": "first", "status": "loaded", "dataURL": "data:image/png;base64,\(logoData.base64EncodedString())"
        ])
        precondition(session.authorize(requestId: "first", selection: nil) == .cancelled)
        precondition(session.authorize(requestId: "first", selection: unrelated) == .rejected)
        precondition(session.read(reference).status == .loaded)
        for name in ["invalid.png", "missing.png"] {
            precondition(session.read("assets/brand/" + name).status == .unavailable)
        }
        for reference in [
            "中文%20image.png", "assets/brand/../brand/logo.png", "assets/brand/%2e%2e/brand/logo.png",
            "assets/brand/escape.png", "assets/brand/other-folder/\(outside.lastPathComponent)",
            "assets/brand/other-image.png"
        ] {
            precondition(session.read(reference).status == .outsideScope, reference)
        }

        var replacement = PreviewImageSession(requestId: "second", document: nextReadme)
        session.cancel()
        precondition(session.read(reference).status == .stale)
        precondition(replacement.authorize(requestId: "first", selection: brand) == .stale)
        precondition(replacement.read(reference).payload == ["requestId": "second", "status": "accessDenied"])

        let restored = chmod(root.path, 0o700)
        precondition(restored == 0)
        precondition(replacement.authorize(requestId: "second", selection: root) == .granted)
        let oldDirectory = replacement
        precondition(replacement.authorize(requestId: "second", selection: brand) == .granted)
        precondition(oldDirectory.read(reference).status == .stale)
        replacement.cancel()
        precondition(replacement.authorize(requestId: "second", selection: brand) == .stale)
        precondition(replacement.read(reference).status == .stale)

        print("Quick Look file boundary: UTF-8, NUL, quota, encoded filename, traversal/protocol/symlink/directory rejection passed")
        print("Quick Look image authorization: denial, cancellation, unrelated selection, nested PNG bytes, scope, replacement and dismissal passed")
    }
}
