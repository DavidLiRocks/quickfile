import Foundation
import Darwin
@main struct HistoryTests {
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let inbox = root.appendingPathComponent("inbox", isDirectory: true)
        let file = root.appendingPathComponent("preview.md")
        try Data("# Preview history\n".utf8).write(to: file)
        let start = DispatchTime.now().uptimeNanoseconds
        let input = try PreviewFiles.textStamped(file).source
        try PreviewHistory.write(input, inbox: inbox)
        let firstMs = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6
        try PreviewHistory.write(input, inbox: inbox)
        let records = try FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
        precondition(records.count == 1, "pending duplicate must coalesce")
        let item = try JSONSerialization.jsonObject(with: Data(contentsOf: records[0])) as! [String: Any]
        precondition(item["path"] as? String == input.path)
        precondition(UUID(uuidString: item["eventId"] as! String) != nil)
        var meta = stat(); _ = stat(file.path, &meta)
        precondition(item["inode"] as? String == String(meta.st_ino))
        var failed = false
        let forbidden = root.appendingPathComponent("bad.txt"); try Data().write(to: forbidden)
        do { try PreviewHistory.write(PreviewHistorySource(path: forbidden.path, device: input.device, inode: input.inode), inbox: inbox) } catch { failed = true }
        precondition(failed)
        // Inbox files cannot redirect writes outside the owned directory.
        let badInbox = root.appendingPathComponent("bad-inbox", isDirectory: true)
        try FileManager.default.createDirectory(at: badInbox, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        try FileManager.default.createSymbolicLink(atPath: badInbox.appendingPathComponent(".lock").path, withDestinationPath: file.path)
        failed = false; do { try PreviewHistory.write(input, inbox: badInbox) } catch { failed = true }; precondition(failed)
        let text = try String(contentsOf: file, encoding: .utf8); precondition(text == "# Preview history\n")
        // The callback may return/revoke access before background IO. Writing
        // uses only the stamp captured from the successful read's existing fd.
        try FileManager.default.removeItem(at: file)
        let afterGrant = root.appendingPathComponent("after-grant", isDirectory: true)
        try PreviewHistory.write(input, inbox: afterGrant)
        let afterRecords = try FileManager.default.contentsOfDirectory(atPath: afterGrant.path)
        precondition(afterRecords.filter { $0.hasSuffix(".json") }.count == 1)
        let result: [String: Any] = ["passed": true, "deduplicatedRecords": records.count, "firstWriteMs": firstMs, "event": item]
        let output = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
        try output.write(to: root.appendingPathComponent("result.json"))
    }
}
