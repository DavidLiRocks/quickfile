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
        precondition(content.nodes.map(\.depth) == [1, 2, 1])
        precondition(content.nodes.map(\.title) == ["Chapter", "Section", "External"])
        precondition(content.nodes[2].destination == nil)
        let sampled = PreviewPDFRail(nodes: Array(repeating: content.nodes, count: 30).flatMap { $0 })
        sampled.currentRow = 89
        precondition(sampled.currentMark == 39 && sampled.intrinsicContentSize.height == 334)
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
        let button = view.rail
        let panel = view.panel, tree = view.outline
        let backdrop = view.subviews.compactMap { $0 as? PreviewPDFBackdrop }.first!
        view.setFrameSize(NSSize(width: 535, height: 600)); view.layoutSubtreeIfNeeded()
        precondition(view.pdfView.frame == view.bounds && button.isHidden && panel.isHidden)
        view.setFrameSize(NSSize(width: 536, height: 600)); view.layoutSubtreeIfNeeded()
        precondition(view.pdfView.frame == view.bounds && !button.isHidden && panel.isHidden)
        precondition(button.frame.minX == 4 && button.frame.width == 16 && button.frame.height == 38 && button.isEnabled)
        func openOutline() {
            let zoom = view.pdfView.scaleFactor
            button.performClick(nil)
            view.layoutSubtreeIfNeeded()
            precondition(!panel.isHidden && !backdrop.isHidden && button.isAccessibilityExpanded())
            precondition(panel.frame.width == 320 && panel.frame.minX == button.frame.minX && panel.frame.maxY == button.frame.maxY)
            precondition(view.pdfView.frame == view.bounds && tree.numberOfRows == 3)
            precondition(view.pdfView.scaleFactor == zoom)
        }
        openOutline()
        precondition(tree.closeOverlay?() == true && tree.closeOverlay?() == false)
        openOutline()
        backdrop.dismiss?()
        precondition(panel.isHidden && backdrop.isHidden && !button.isAccessibilityExpanded())
        openOutline()
        tree.selectRowIndexes(IndexSet(integer: 2), byExtendingSelection: false)
        tree.activate?()
        precondition(!panel.isHidden, "external bookmark is not actionable")
        tree.selectRowIndexes(IndexSet(integer: 1), byExtendingSelection: false)
        tree.activate?()
        precondition(panel.isHidden && backdrop.isHidden && view.pdfView.frame == view.bounds)
        openOutline()
        view.setFrameSize(NSSize(width: 900, height: 399)); view.layoutSubtreeIfNeeded()
        precondition(panel.isHidden && backdrop.isHidden && button.isHidden && view.pdfView.frame == view.bounds)
        view.setFrameSize(NSSize(width: 900, height: 700)); view.layoutSubtreeIfNeeded()
        precondition(panel.isHidden && !button.isHidden && view.pdfView.frame == view.bounds)
        controller.viewDidDisappear(); controller.viewDidDisappear()
        precondition(controller.view.subviews.isEmpty)
        checkHover(content)
        try FileManager.default.removeItem(at: fixture)
        let result: [String: Any] = ["status": "passed", "checks": ["PDF parse/bookmarks", "read-only permissions", "internal-only actions", "invalid bytes", "reentrant cancel A -> B", "535/536 layout", "rail sampling, hover, keyboard and page tracking", "outline dismissal and resize", "idempotent dispose"], "scope": "production Swift component; no Finder/provider or physical input claim"]
        try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: out, options: .atomic)
    }

    static func checkHover(_ content: PreviewPDFContent) {
        let rect = NSRect(x: 0, y: 0, width: 900, height: 700)
        let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
        let view = PreviewPDFView(frame: rect, content: content)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        let rail = view.rail
        let panel = view.panel, list = view.outline
        func move(_ x: CGFloat, _ y: CGFloat) {
            let point = view.convert(NSPoint(x: x, y: y), to: nil)
            view.mouseMoved(with: NSEvent.mouseEvent(with: .mouseMoved, location: point, modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)!)
        }
        func press(_ code: UInt16) {
            list.keyDown(with: NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)!)
        }
        func settle() { RunLoop.current.run(until: Date().addingTimeInterval(0.16)) }
        settle()
        move(rail.frame.midX, rail.frame.midY)
        move(500, 400); settle()
        precondition(panel.isHidden, "a quick pass should not open the list")
        move(rail.frame.midX, rail.frame.midY)
        precondition(panel.isHidden)
        settle()
        precondition(!panel.isHidden && !list.keyboardNavigation)
        move(150, panel.frame.midY)
        precondition(!panel.isHidden && list.hoveredRow == 1, "a short list must not scroll beyond its first row")
        move(500, 400)
        precondition(panel.isHidden && rail.currentMark == 0)
        view.pdfView.go(to: content.document.page(at: 1)!)
        settle()
        precondition(rail.currentMark == 1, "track page changes even when the panel is closed")
        rail.performClick(nil)
        precondition(list.selectedRow == 1)
        move(500, 400)
        precondition(!panel.isHidden, "preserve keyboard focus")
        press(115) // Home
        precondition(list.selectedRow == 0)
        press(119) // End skips the external bookmark.
        precondition(list.selectedRow == 1)
        press(126) // Up
        press(36) // Enter
        settle(); settle()
        precondition(panel.isHidden && rail.currentMark == 0 && view.pdfView.currentPage === content.document.page(at: 0))
        rail.performClick(nil)
        press(53) // Escape
        precondition(panel.isHidden)
        move(rail.frame.midX, rail.frame.midY)
        view.dispose(); settle()
        precondition(panel.isHidden)
    }
}
