import AppKit
import PDFKit

@main struct PresentationTests {
    static func main() throws {
        _ = NSApplication.shared
        let compact = NSSize(width: 320, height: 600), full = NSSize(width: 900, height: 700)
        for (width, height, expected) in [(320.0, 600.0, false), (900, 300, false), (535.99, 700, false), (900, 399.99, false), (536, 400, true), (900, 700, true), (0, 0, false), (-1, 700, false), (Double.infinity, 700, false), (900, Double.nan, false)] {
            precondition(PreviewPresentation.isFull(NSSize(width: width, height: height)) == expected)
        }
        let source = PreviewHistorySource(path: "/fixtures/panel.md", device: "1", inode: "2")
        var admission = PreviewHistoryAdmission()
        precondition(admission.take(source, size: full) == nil) // Preparation's default bounds.
        admission.committed = true
        precondition(admission.take(source, size: full) == nil) // Still offscreen.
        admission.presented = true
        precondition(admission.take(source, size: compact) == nil) // Finder compact preview.
        precondition(admission.take(nil, size: full) == nil) // Missing successful source.
        precondition(admission.take(source, size: full)?.inode == "2") // Promoted to full preview.
        precondition(admission.take(source, size: full) == nil) // At most once per request.
        admission = PreviewHistoryAdmission(presented: true)
        precondition(admission.take(source, size: full) == nil) // Replacement hasn't committed.
        admission.committed = true; admission.presented = false
        precondition(admission.take(source, size: full) == nil) // Closed before stable layout.

        let page = PDFPage(image: NSImage(size: NSSize(width: 300, height: 500), flipped: false) { rect in
            NSColor.white.setFill(); rect.fill(); return true
        })!
        let document = PDFDocument(); document.insert(page, at: 0)
        let root = PDFOutline(), heading = PDFOutline(); heading.label = "Heading"
        heading.destination = PDFDestination(page: page, at: .zero); root.insertChild(heading, at: 0); document.outlineRoot = root
        let content = try PreviewPDFContent(data: document.dataRepresentation()!)
        let view = PreviewPDFView(frame: NSRect(origin: .zero, size: compact), content: content)
        let button = view.subviews.compactMap { $0 as? NSButton }.first!
        let sidebar = view.subviews.compactMap { $0 as? NSScrollView }.first!
        view.layout()
        precondition(button.isHidden && !button.isEnabled && sidebar.isHidden)
        precondition(view.pdfView.frame.size == compact) // No unused outline toolbar.
        view.setFrameSize(full); view.layout()
        precondition(!button.isHidden && button.isEnabled && !sidebar.isHidden)
        precondition(view.pdfView.frame.width == full.width - 216)
        view.setFrameSize(compact); view.layout()
        precondition(button.isHidden && sidebar.isHidden && view.pdfView.frame.size == compact)
        view.dispose()
        print("Quick Look sizes, post-commit/presentation history admission, replacement/close/dedup and compact/full PDF layout passed")
    }
}
