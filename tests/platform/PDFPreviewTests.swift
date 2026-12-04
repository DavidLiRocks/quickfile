// Compiled alongside production Swift. Run only in a separately granted native window.
import AppKit
import PDFKit
import CoreGraphics

@main struct PDFPreviewTests {
    // Deterministic fixture: PDFKit's in-memory outline editing did not survive
    // dataRepresentation on this SDK. Encode the PDF outline objects explicitly.
    static func fixtureData() -> Data {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>",
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 9 0 R >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 10 0 R >>",
            "<< /Type /Outlines /First 6 0 R /Last 8 0 R /Count 3 >>",
            "<< /Title (Chapter) /Parent 5 0 R /First 7 0 R /Last 7 0 R /Next 8 0 R /Count 1 /Dest [3 0 R /Fit] >>",
            "<< /Title (Section) /Parent 6 0 R /Dest [4 0 R /Fit] >>",
            "<< /Title (External) /Parent 5 0 R /Prev 6 0 R /A << /S /URI /URI (https://example.invalid/) >> >>",
            "<< /Length 0 >>\nstream\n\nendstream",
            "<< /Length 0 >>\nstream\n\nendstream",
        ]
        var data = Data("%PDF-1.7\n".utf8), offsets = [0]
        for (index, object) in objects.enumerated() {
            offsets.append(data.count); data.append(Data("\(index + 1) 0 obj\n\(object)\nendobj\n".utf8))
        }
        let xref = data.count
        data.append(Data("xref\n0 \(objects.count + 1)\n0000000000 65535 f \n".utf8))
        for offset in offsets.dropFirst() { data.append(Data(String(format: "%010d 00000 n \n", offset).utf8)) }
        data.append(Data("trailer\n<< /Size \(objects.count + 1) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n".utf8))
        return data
    }
    static func main() throws {
        guard CommandLine.arguments.count == 2 else { fatalError("output JSON path required") }
        _ = NSApplication.shared
        let out = URL(fileURLWithPath: CommandLine.arguments[1])
        let fixture = out.deletingLastPathComponent().appendingPathComponent("platform-owned-preview.pdf")
        let bytes = fixtureData(); try bytes.write(to: fixture, options: .atomic)
        let source = PDFDocument(data: bytes)!
        precondition(PDFDocument(data: bytes)?.outlineRoot?.numberOfChildren == 2, "fixture must serialize both outline roots")
        let content = try PreviewPDFContent(data: bytes)
        FileHandle.standardError.write(Data("Fixture roots=\(source.outlineRoot?.numberOfChildren ?? -1); parsed roots=\(content.roots.count), nodes=\(content.nodes.count)\n".utf8))
        precondition(content.nodes.count == 3 && content.roots.count == 2)
        precondition(content.roots[0].children[0].parent === content.roots[0])
        precondition(content.roots[1].destination == nil)
        precondition(!content.document.allowsFormFieldEntry && !content.document.allowsCommenting && !content.document.allowsDocumentChanges)
        precondition(SafePreviewPDFView.internalDestination(PDFActionURL(url: URL(string: "https://example.invalid/")!), document: content.document) == nil)
        precondition(SafePreviewPDFView.internalDestination(PDFActionGoTo(destination: content.nodes[0].destination!), document: content.document) != nil)
        precondition(SafePreviewPDFView.internalDestination(PDFActionGoTo(destination: PDFDestination(page: source.page(at: 0)!, at: .zero)), document: content.document) == nil)
        var badRejected = false
        do { _ = try PreviewPDFContent(data: Data("invalid".utf8)) } catch { badRejected = true }
        precondition(badRejected)

        // Cancelled A completes synchronously, preparing B on this same controller.
        // A's old return/worker/dispose must never clear the new native PDF view.
        let controller = PreviewViewController(); var oldCancelled = 0, newCompleted = 0, failure: Error?
        controller.preparePreviewOfFile(at: fixture) { error in
            if error != nil { oldCancelled += 1 }
            controller.preparePreviewOfFile(at: fixture) { error in failure = error; newCompleted += 1 }
        }
        controller.viewDidDisappear()
        let deadline = Date().addingTimeInterval(8)
        while newCompleted == 0 && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        precondition(oldCancelled == 1 && newCompleted == 1 && failure == nil)
        let view = controller.view.subviews.compactMap { $0 as? PreviewPDFView }.first!
        precondition(view.pdfView.document != nil)
        view.setFrameSize(NSSize(width: 535, height: 600)); view.layoutSubtreeIfNeeded()
        precondition(view.pdfView.frame.width == 535)
        view.setFrameSize(NSSize(width: 536, height: 600)); view.layoutSubtreeIfNeeded()
        precondition(view.pdfView.frame.width == 320)
        controller.viewDidDisappear(); controller.viewDidDisappear()
        precondition(controller.view.subviews.isEmpty)
        try FileManager.default.removeItem(at: fixture)
        let result: [String: Any] = ["status": "passed", "checks": ["PDF parse/bookmarks", "read-only permissions", "internal-only actions", "invalid bytes", "reentrant cancel A -> B", "535/536 layout", "idempotent dispose"], "scope": "production Swift component; no Finder/provider or physical input claim"]
        try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: out, options: .atomic)
    }
}
