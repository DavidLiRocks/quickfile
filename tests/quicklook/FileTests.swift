import Foundation

@main
struct FileTests {
    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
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
        print("Quick Look file boundary: UTF-8, NUL, quota, encoded filename, traversal/protocol/symlink/directory rejection passed")
    }
}
