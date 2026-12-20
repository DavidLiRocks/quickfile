import AppKit
import Quartz
import QuartzCore
import WebKit
import OSLog
import Darwin
import PDFKit

enum PreviewFailure: Error { case invalidFile, tooLarge, invalidEncoding, forbiddenResource, accessDenied, cancelled, renderer }


// Only system environment enters this bridge. Main-app preferences are never read.
enum PreviewAppearance: String { case light, dark }
struct PreviewEnvironment: Equatable {
    let systemAppearance: PreviewAppearance
    let preferredLanguages: [String]
    static func capture(_ view: NSView) -> PreviewEnvironment {
        let appearance: PreviewAppearance = view.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? .dark : .light
        let languages = Array(Locale.preferredLanguages.filter { value in
            value.utf8.count <= 64 && value.range(of: "^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$", options: .regularExpression) != nil
        }.prefix(16))
        return PreviewEnvironment(systemAppearance: appearance, preferredLanguages: languages)
    }
    var payload: [String: Any] { ["systemAppearance": systemAppearance.rawValue, "preferredLanguages": preferredLanguages] }
}

private final class PreviewLifetime {
    private let lock = NSLock()
    private var cancelled = false
    func cancel() { lock.lock(); cancelled = true; lock.unlock() }
    var active: Bool { lock.lock(); defer { lock.unlock() }; return !cancelled }
}

struct PreviewHistorySource {
    let path: String
    let device: String
    let inode: String
}
// Match src/quicklook/viewport.ts. Dimensions are host content points, never
// backing pixels. The preparation view's default size is not an admission.
enum PreviewPresentation {
    static func isFull(_ size: NSSize) -> Bool {
        size.width.isFinite && size.height.isFinite && size.width >= 536 && size.height >= 400
    }
}
struct PreviewHistoryAdmission {
    var committed = false
    var presented = false
    private(set) var recorded = false
    mutating func take(_ source: PreviewHistorySource?, size: NSSize) -> PreviewHistorySource? {
        guard committed, presented, !recorded, PreviewPresentation.isFull(size), let source else { return nil }
        recorded = true; return source
    }
}

struct PreviewImageResult {
    enum Status: String { case loaded, accessDenied, unavailable, outsideScope, budgetExceeded, busy, stale }

    let requestId: String
    let status: Status
    var dataURL: String? = nil

    var payload: [String: String] {
        var result = ["requestId": requestId, "status": status.rawValue]
        result["dataURL"] = dataURL
        return result
    }
}

struct PreviewImageFolder {
    fileprivate let selection: URL
    fileprivate let root: URL
    fileprivate let relativeComponents: [String]
}

struct PreviewImageSession {
    enum Authorization: String { case granted, cancelled, rejected, accessDenied, busy, stale }

    let requestId: String
    let document: URL
    private var folder: PreviewImageFolder?
    private var lifetime = PreviewLifetime()

    init(requestId: String, document: URL) {
        self.requestId = requestId
        self.document = document
    }

    var active: Bool { lifetime.active }
    var hasFolder: Bool { folder != nil }
    func cancel() { lifetime.cancel() }

    mutating func authorize(requestId stamp: String, selection: URL?) -> Authorization {
        guard active, stamp == requestId else { return .stale }
        guard let selection else { return .cancelled }
        do {
            let selectedFolder = try PreviewFiles.imageFolder(selection, document: document)
            lifetime.cancel()
            lifetime = PreviewLifetime()
            folder = selectedFolder
            return .granted
        } catch PreviewFailure.accessDenied {
            return .accessDenied
        } catch {
            return .rejected
        }
    }

    func read(_ reference: String) -> PreviewImageResult {
        guard active else { return PreviewImageResult(requestId: requestId, status: .stale) }
        do {
            let image = try PreviewFiles.image(reference, document: document, folder: folder)
            return PreviewImageResult(requestId: requestId, status: .loaded, dataURL: image)
        } catch PreviewFailure.accessDenied {
            return PreviewImageResult(requestId: requestId, status: .accessDenied)
        } catch PreviewFailure.forbiddenResource {
            return PreviewImageResult(requestId: requestId, status: .outsideScope)
        } catch {
            return PreviewImageResult(requestId: requestId, status: .unavailable)
        }
    }
}

enum PreviewFiles {
    static func read(_ url: URL, limit: Int) throws -> Data {
        let fd = url.withUnsafeFileSystemRepresentation { Darwin.open($0!, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK) }
        guard fd >= 0 else { throw PreviewFailure.invalidFile }
        return try readDescriptor(fd, limit: limit)
    }
    private static func readDescriptor(_ fd: Int32, limit: Int, capture: ((stat) -> Void)? = nil) throws -> Data {
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { throw PreviewFailure.invalidFile }
        guard info.st_size <= limit else { throw PreviewFailure.tooLarge }
        capture?(info)
        let bytes = try handle.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { throw PreviewFailure.tooLarge }
        return bytes
    }
    static func readStamped(_ url: URL, limit: Int) throws -> (data: Data, source: PreviewHistorySource) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let fd = url.withUnsafeFileSystemRepresentation { Darwin.open($0!, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK) }
        guard fd >= 0 else { throw PreviewFailure.invalidFile }
        var source: PreviewHistorySource?
        let data = try readDescriptor(fd, limit: limit) { info in
            source = PreviewHistorySource(path: url.path, device: String(info.st_dev), inode: String(info.st_ino))
        }
        guard let source else { throw PreviewFailure.invalidFile }
        return (data, source)
    }
    static func textStamped(_ url: URL) throws -> (text: String, source: PreviewHistorySource) {
        guard ["md", "markdown"].contains(url.pathExtension.lowercased()) else { throw PreviewFailure.invalidFile }
        let input = try readStamped(url, limit: 5 * 1024 * 1024)
        guard !input.data.contains(0), let text = String(data: input.data, encoding: .utf8) else { throw PreviewFailure.invalidEncoding }
        return (text, input.source)
    }
    static func text(_ url: URL) throws -> String { try textStamped(url).text }
    static func pdfStamped(_ url: URL) throws -> (data: Data, source: PreviewHistorySource) {
        guard url.pathExtension.lowercased() == "pdf" else { throw PreviewFailure.invalidFile }
        return try readStamped(url, limit: 64 * 1024 * 1024)
    }
    static func pdf(_ url: URL) throws -> Data { try pdfStamped(url).data }
    private static func imageRoot(_ document: URL) -> URL {
        document.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL
    }

    fileprivate static func imageFolder(_ selection: URL, document: URL) throws -> PreviewImageFolder {
        guard selection.isFileURL else { throw PreviewFailure.forbiddenResource }
        let scoped = selection.startAccessingSecurityScopedResource()
        defer { if scoped { selection.stopAccessingSecurityScopedResource() } }
        let documentRoot = imageRoot(document).pathComponents
        let root = selection.resolvingSymlinksInPath().standardizedFileURL
        guard root.pathComponents.starts(with: documentRoot) else { throw PreviewFailure.forbiddenResource }
        let directory = try openImageDirectory(root)
        Darwin.close(directory)
        return PreviewImageFolder(selection: selection, root: root,
                                  relativeComponents: Array(root.pathComponents.dropFirst(documentRoot.count)))
    }

    private static func imageOpenFailure(_ code: Int32) -> PreviewFailure {
        switch code {
        case EACCES, EPERM: return .accessDenied
        case ELOOP: return .forbiddenResource
        default: return .invalidFile
        }
    }

    private static func openImageDirectory(_ url: URL) throws -> Int32 {
        // Protect the canonical anchor and its ancestors from replacement links.
        let directory = url.withUnsafeFileSystemRepresentation {
            Darwin.open($0!, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
        }
        guard directory >= 0 else { throw imageOpenFailure(errno) }
        return directory
    }

    static func image(_ reference: String, document: URL, folder: PreviewImageFolder? = nil) throws -> String {
        guard reference.utf8.count <= 4096, !reference.isEmpty,
              !reference.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              !reference.contains("\\"), !reference.hasPrefix("/"),
              let parts = URLComponents(string: reference), parts.scheme == nil, parts.host == nil,
              parts.query == nil, let relative = parts.percentEncodedPath.removingPercentEncoding,
              !relative.hasPrefix("/"), !relative.contains("\\"), !relative.contains("\0")
        else { throw PreviewFailure.forbiddenResource }
        let components = relative.split(separator: "/").filter { $0 != "." }.map(String.init)
        let prefix = folder?.relativeComponents ?? []
        guard components.count > prefix.count, !components.contains(".."), components.starts(with: prefix)
        else { throw PreviewFailure.forbiddenResource }
        let authority = folder?.selection ?? document
        let scoped = authority.startAccessingSecurityScopedResource()
        defer { if scoped { authority.stopAccessingSecurityScopedResource() } }
        let root = folder?.root ?? imageRoot(document)
        let rootComponents = root.pathComponents
        let relativePath = components.dropFirst(prefix.count).joined(separator: "/")
        let target = root.appendingPathComponent(relativePath).resolvingSymlinksInPath().standardizedFileURL
        guard target.pathComponents.starts(with: rootComponents),
              target.pathComponents.count > rootComponents.count else { throw PreviewFailure.forbiddenResource }
        // Each canonical component is then opened without following replacement links.
        var directory = try openImageDirectory(root)
        defer { Darwin.close(directory) }
        let targetComponents = target.pathComponents.dropFirst(rootComponents.count)
        for component in targetComponents.dropLast() {
            let next = openat(directory, component, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)
            guard next >= 0 else { throw imageOpenFailure(errno) }
            Darwin.close(directory); directory = next
        }
        let fd = openat(directory, target.lastPathComponent, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { throw imageOpenFailure(errno) }
        let data: Data
        do {
            data = try readDescriptor(fd, limit: 8 * 1024 * 1024)
        } catch {
            let failure = error as NSError
            let posix = (failure.userInfo[NSUnderlyingErrorKey] as? NSError) ?? failure
            if posix.domain == NSPOSIXErrorDomain, posix.code == Int(EACCES) || posix.code == Int(EPERM) {
                throw PreviewFailure.accessDenied
            }
            throw error
        }
        let mime: String
        if data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) { mime = "image/png" }
        else if data.starts(with: [255, 216, 255]) { mime = "image/jpeg" }
        else if data.starts(with: Array("GIF87a".utf8)) || data.starts(with: Array("GIF89a".utf8)) { mime = "image/gif" }
        else if data.starts(with: Array("RIFF".utf8)), data.count >= 12, data[8..<12] == Data("WEBP".utf8) { mime = "image/webp" }
        else if target.pathExtension.lowercased() == "svg", String(data: data, encoding: .utf8) != nil { mime = "image/svg+xml" }
        else { throw PreviewFailure.invalidFile }
        // SVG is sanitized again by the shared JS SVG policy before becoming a Blob.
        return "data:\(mime);base64,\(data.base64EncodedString())"
    }
}

final class PreviewAssets: NSObject, WKURLSchemeHandler {
    private let root: URL
    init(root: URL) { self.root = root.resolvingSymlinksInPath().standardizedFileURL }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        do {
            guard let url = task.request.url, url.scheme == "qf-quicklook", url.host == "preview",
                  let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath.removingPercentEncoding
            else { throw PreviewFailure.forbiddenResource }
            let target = root.appendingPathComponent(String(path.dropFirst())).resolvingSymlinksInPath().standardizedFileURL
            guard target.path.hasPrefix(root.path + "/") else { throw PreviewFailure.forbiddenResource }
            let mime: String
            switch target.pathExtension {
            case "html": mime = "text/html"
            case "js", "mjs": mime = "text/javascript"
            case "css": mime = "text/css"
            case "wasm": mime = "application/wasm"
            case "woff2": mime = "font/woff2"
            case "woff": mime = "font/woff"
            case "ttf": mime = "font/ttf"
            default: throw PreviewFailure.forbiddenResource
            }
            let data = try PreviewFiles.read(target, limit: 16 * 1024 * 1024)
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                "Content-Type": mime, "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            ])!
            task.didReceive(response); task.didReceive(data); task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

private final class PreviewBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: PreviewViewController?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "qf-quicklook",
              message.frameInfo.request.url?.host == "preview",
              message.frameInfo.request.url?.path == "/index.html", let owner, owner.owns(message) else {
            replyHandler(nil, "QUICKLOOK_FRAME_REJECTED"); return
        }
        owner.receive(message.body, reply: replyHandler)
    }
}

final class PreviewViewController: NSViewController, QLPreviewingController, WKNavigationDelegate {
    private let logger = Logger(subsystem: "dev.quickfile.reader.quicklook", category: "preview")
    private var web: WKWebView?
    private var pdf: PreviewPDFView?
    private let bridge = PreviewBridge()
    private var historySource: PreviewHistorySource?
    private var historyAdmission = PreviewHistoryAdmission()
    private var historyWork: DispatchWorkItem?
    private var historyEpoch = 0
    private var presented = false
    private var source: URL?
    private var requestId = UUID().uuidString
    private var text: String?
    private var ready = false
    private var completion: ((Error?) -> Void)?
    private var watchdog: DispatchWorkItem?
    private var resourceBytes = 0
    private var pendingImages = 0
    // The panel grants process-wide access until its implicit scope is ended.
    // Serialize image reads across controllers and drain them before showing it.
    private static let imageQueue = DispatchQueue(label: "dev.quickfile.quicklook.images", qos: .userInitiated)
    private static var activeImagePicker: NSOpenPanel?
    private static weak var imageAuthorizationOwner: PreviewViewController?
    private weak var imagePicker: NSOpenPanel?
    private var imageAccessDenied = false
    private var imageCache = [String: String]()
    private var imageSession: PreviewImageSession?
    private var lifetime = PreviewLifetime()
    private var appearanceObservation: NSKeyValueObservation?
    private var environmentObservers = [NSObjectProtocol]()
    private var lastEnvironment: PreviewEnvironment?
    fileprivate func owns(_ message: WKScriptMessage) -> Bool { message.webView === web && web != nil }
    private func observeEnvironment() {
        guard appearanceObservation == nil else { return }
        appearanceObservation = view.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { [weak self] in self?.updateEnvironment() }
        }
        for name in [NSLocale.currentLocaleDidChangeNotification, NSApplication.didBecomeActiveNotification] {
            environmentObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.updateEnvironment() })
        }
    }
    private func stopObservingEnvironment() {
        appearanceObservation?.invalidate(); appearanceObservation = nil
        environmentObservers.forEach { NotificationCenter.default.removeObserver($0) }; environmentObservers.removeAll()
        lastEnvironment = nil
    }
    private func updateEnvironment() {
        if let pdf { pdf.updateEnvironment(); return }
        guard ready, source != nil, let web else { return }
        let environment = PreviewEnvironment.capture(view)
        guard environment != lastEnvironment else { return }
        lastEnvironment = environment
        var payload = environment.payload; payload["requestId"] = requestId
        web.callAsyncJavaScript("return window.quickFileQuickLook.updateEnvironment(input)", arguments: ["input": payload], in: nil, in: .page) { _ in }
    }
    private func discardWeb() {
        let old = web; web = nil
        old?.navigationDelegate = nil
        old?.evaluateJavaScript("window.quickFileQuickLook?.dispose()", completionHandler: nil)
        old?.stopLoading(); old?.configuration.userContentController.removeScriptMessageHandler(forName: "quickLook"); old?.removeFromSuperview()
    }
    private func discardPDF() { let old = pdf; pdf = nil; old?.dispose(); old?.removeFromSuperview() }
    deinit {
        lifetime.cancel(); imageSession?.cancel(); watchdog?.cancel(); historyWork?.cancel(); appearanceObservation?.invalidate()
        if let panel = imagePicker {
            DispatchQueue.main.async { [weak panel] in panel?.cancel(nil) }
        }
        environmentObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }
    // Release assets always belong to this extension bundle, never a source folder.
    var assetsRoot: URL { Bundle(for: PreviewViewController.self).resourceURL!.appendingPathComponent("Assets") }

    override func loadView() {
        view = NSView(frame: NSRect(x: 0, y: 0, width: 900, height: 700))
        preferredContentSize = NSSize(width: 900, height: 700)
    }
    override func viewDidAppear() {
        super.viewDidAppear(); presented = true; historyAdmission.presented = true; scheduleHistory()
        // Finder can present a replacement controller while retaining the
        // previous one and its open panel.
        if let owner = Self.imageAuthorizationOwner, owner !== self,
           let source, owner.source?.path != source.path {
            owner.revokeFolderAccess()
        }
    }
    override func viewDidLayout() { super.viewDidLayout(); scheduleHistory() }
    private func scheduleHistory() {
        historyEpoch &+= 1; let epoch = historyEpoch
        historyWork?.cancel(); historyWork = nil
        guard lifetime.active, historyAdmission.committed, presented, !historyAdmission.recorded,
              PreviewPresentation.isFull(view.bounds.size) else { return }
        let stamp = requestId
        // Wait for host sizing to settle after prepare. Finder may attach at the
        // preferred 900x700 size before assigning the compact preview's bounds.
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.requestId == stamp, self.historyEpoch == epoch, self.lifetime.active, self.presented else { return }
            self.historyWork = nil
            if let source = self.historyAdmission.take(self.historySource, size: self.view.bounds.size) {
                self.historySource = nil; PreviewHistory.record(source)
            }
        }
        historyWork = work; DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: work)
    }
    func preparePreviewOfFile(at url: URL, completionHandler: @escaping (Error?) -> Void) {
        logger.info("Preparing file preview")
        _ = view; observeEnvironment()
        lifetime.cancel()
        discardImageSession()
        requestId = UUID().uuidString; let stamp = requestId
        finish(PreviewFailure.cancelled)
        // A host completion may re-enter prepare. Its later intent owns the view.
        guard requestId == stamp else { completionHandler(PreviewFailure.cancelled); return }
        lifetime = PreviewLifetime()
        source = url; historySource = nil; historyAdmission = PreviewHistoryAdmission(presented: presented); text = nil; ready = false; lastEnvironment = nil; resourceBytes = 0; pendingImages = 0
        completion = completionHandler
        discardWeb(); discardPDF()
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.requestId == stamp else { return }
            self.finish(PreviewFailure.renderer)
        }; watchdog = timeout; DispatchQueue.main.asyncAfter(deadline: .now() + 20, execute: timeout)
        if url.pathExtension.lowercased() == "pdf" {
            let lifetime = lifetime
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let result = Result { () throws -> (PreviewPDFContent, PreviewHistorySource) in
                    guard lifetime.active else { throw PreviewFailure.cancelled }
                    let input = try PreviewFiles.pdfStamped(url)
                    guard lifetime.active else { throw PreviewFailure.cancelled }
                    return (try PreviewPDFContent(data: input.data), input.source)
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.requestId == stamp, lifetime.active else { return }
                    switch result {
                    case .success(let (content, historySource)):
                        self.historySource = historySource
                        let pdf = PreviewPDFView(frame: self.view.bounds, content: content)
                        pdf.autoresizingMask = [.width, .height]; self.pdf = pdf; self.view.addSubview(pdf)
                        self.logger.info("PDF body committed"); self.finish(nil)
                    case .failure(let error): self.finish(error)
                    }
                }
            }
            return
        }
        imageSession = PreviewImageSession(requestId: stamp, document: url)
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(WKUserScript(source: "window.quickFileQuickLookRequestId = \"\(stamp)\";", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.setURLSchemeHandler(PreviewAssets(root: assetsRoot), forURLScheme: "qf-quicklook")
        bridge.owner = self; config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "quickLook")
        let web = WKWebView(frame: view.bounds, configuration: config); self.web = web
        web.autoresizingMask = [.width, .height]; web.navigationDelegate = self
        web.allowsMagnification = true; view.addSubview(web)
        let rules = "[{\"trigger\":{\"url-filter\":\"^[a-z]+://\"},\"action\":{\"type\":\"block\"}}]"
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "QuickFileQuickLookOffline", encodedContentRuleList: rules) { [weak self, weak web] rules, error in
            guard let self, self.requestId == stamp, self.lifetime.active, let web else { return }
            guard let rules, error == nil else {
                if let error { self.logger.error("Offline rule compilation code: \((error as NSError).code)") }
                self.finish(PreviewFailure.renderer); return
            }
            web.configuration.userContentController.add(rules)
            web.load(URLRequest(url: URL(string: "qf-quicklook://preview/index.html")!))
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = Result { try PreviewFiles.textStamped(url) }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.requestId == stamp, self.lifetime.active else { return }
                switch result {
                case .success(let input): self.text = input.text; self.historySource = input.source; self.renderIfReady()
                case .failure(let error): self.finish(error)
                }
            }
        }
    }
    private func renderIfReady() {
        guard lifetime.active, ready, let text, let source, let web else { return }
        self.text = nil; let stamp = requestId
        let environment = PreviewEnvironment.capture(view); lastEnvironment = environment
        web.callAsyncJavaScript("await window.quickFileQuickLook.render(input)", arguments: ["input": [
            "requestId": stamp, "name": source.lastPathComponent, "text": text,
            "systemAppearance": environment.systemAppearance.rawValue, "preferredLanguages": environment.preferredLanguages
        ]], in: nil, in: .page) { [weak self] result in
            guard let self, self.requestId == stamp, self.lifetime.active else { return }
            if case .failure(let error) = result { self.finish(error) }
        }
    }

    private func authorizeImages(requestId stamp: String, reply: @escaping (Any?, String?) -> Void) {
        func respond(_ status: PreviewImageSession.Authorization) {
            reply(["requestId": stamp, "status": status.rawValue], nil)
        }
        guard let images = imageSession, imageAccessDenied, presented, let window = view.window, window.isKeyWindow else {
            respond(.rejected); return
        }
        guard Self.activeImagePicker == nil else { respond(.busy); return }
        if let owner = Self.imageAuthorizationOwner, owner !== self { owner.revokeFolderAccess() }
        Self.imageAuthorizationOwner = self
        let panel = NSOpenPanel()
        panel.directoryURL = images.document.deletingLastPathComponent()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = false
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = false
        Self.activeImagePicker = panel
        Self.imageQueue.async { [weak self, panel, window] in
            DispatchQueue.main.async { [weak self, panel, window] in
                guard let self, self.requestId == stamp, images.active, self.presented,
                      self.view.window === window, window.isKeyWindow else {
                    Self.activeImagePicker = nil
                    if images.active { self?.revokeFolderAccess() }
                    respond(.stale); return
                }
                self.imagePicker = panel
                panel.begin { [weak self, weak panel, weak window] response in
                    let selection = response == .OK ? panel?.url : nil
                    if let selection {
                        // Activate the returned URL once while the panel's implicit
                        // access is still live so later reads can restart its scope.
                        if images.active, self?.view.window === window, selection.startAccessingSecurityScopedResource() {
                            selection.stopAccessingSecurityScopedResource()
                        }
                        // End the panel's own access even for rejected or stale results.
                        selection.stopAccessingSecurityScopedResource()
                    }
                    self?.imagePicker = nil
                    let complete = { [weak self, weak window] in
                        let status: PreviewImageSession.Authorization
                        if let self, let window, images.active, self.view.window === window,
                           selection == nil || window.isKeyWindow {
                            status = self.imageSession?.authorize(requestId: stamp, selection: selection) ?? .stale
                        } else {
                            if images.active { self?.revokeFolderAccess() }
                            status = .stale
                        }
                        if status == .granted {
                            self?.imageCache.removeAll()
                            self?.imageAccessDenied = false
                        }
                        if self?.imageSession?.hasFolder != true, Self.imageAuthorizationOwner === self {
                            Self.imageAuthorizationOwner = nil
                        }
                        Self.activeImagePicker = nil
                        respond(status)
                    }
                    if selection != nil, images.active, window?.isKeyWindow == false {
                        // AppKit can restore the preview's key status after the panel callback.
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: complete)
                    } else { complete() }
                }
            }
        }
    }

    private func revokeFolderAccess() {
        guard let images = imageSession else { return }
        let canRetry = imageAccessDenied || images.hasFolder
        discardImageSession()
        imageSession = PreviewImageSession(requestId: images.requestId, document: images.document)
        imageAccessDenied = canRetry
    }

    private func discardImageSession() {
        if Self.imageAuthorizationOwner === self { Self.imageAuthorizationOwner = nil }
        imageSession?.cancel()
        imageSession = nil
        imageCache.removeAll()
        imageAccessDenied = false
        imagePicker?.cancel(nil)
    }

    fileprivate func receive(_ body: Any, reply: @escaping (Any?, String?) -> Void) {
        guard let body = body as? [String: Any], let type = body["type"] as? String else { reply(nil, "INVALID_MESSAGE"); return }
        guard body.count <= 4, type.utf8.count <= 16,
              let stamp = body["requestId"] as? String, stamp.utf8.count == 36 else {
            reply(nil, "INVALID_MESSAGE"); return
        }
        guard lifetime.active, stamp == requestId, source != nil else {
            if type == "imageResult" || type == "authorizeImages" {
                reply(["requestId": stamp, "status": "stale"], nil)
            } else { reply(nil, "STALE_PREVIEW") }
            return
        }
        switch type {
        case "ready":
            guard !ready else { reply(nil, "INVALID_MESSAGE"); return }
            logger.info("Preview assets ready"); ready = true; reply(true, nil); renderIfReady()
        case "rendered": logger.info("Markdown body committed"); reply(true, nil); finish(nil)
        case "failed":
            if let code = body["code"] as? String, code.utf8.count <= 128,
               code.range(of: "^[A-Z_]+$", options: .regularExpression) != nil {
                logger.error("Markdown renderer failed: \(code, privacy: .public)")
            }
            reply(true, nil); finish(PreviewFailure.renderer)
        case "authorizeImages":
            guard body.count == 2 else { reply(nil, "INVALID_MESSAGE"); return }
            authorizeImages(requestId: stamp, reply: reply)
        case "image", "imageResult":
            if imageSession?.hasFolder == true, view.window?.isKeyWindow != true { revokeFolderAccess() }
            guard let images = imageSession else { reply(nil, "STALE_PREVIEW"); return }
            func respond(_ result: PreviewImageResult) {
                if type == "imageResult" { reply(result.payload, nil); return }
                if let image = result.dataURL { reply(image, nil); return }
                switch result.status {
                case .budgetExceeded: reply(nil, "RESOURCE_BUDGET")
                case .stale: reply(nil, "STALE_PREVIEW")
                default: reply(nil, "RESOURCE_UNAVAILABLE")
                }
            }
            guard let reference = body["reference"] as? String, reference.utf8.count <= 4096,
                  resourceBytes < 32 * 1024 * 1024, pendingImages < 64 else {
                respond(PreviewImageResult(requestId: stamp, status: .budgetExceeded)); return
            }
            if let cached = imageCache[reference] {
                respond(PreviewImageResult(requestId: stamp, status: .loaded, dataURL: cached)); return
            }
            guard Self.activeImagePicker == nil else {
                respond(PreviewImageResult(requestId: stamp, status: .busy)); return
            }
            pendingImages += 1
            Self.imageQueue.async { [weak self] in
                let result = images.read(reference)
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.requestId == stamp, self.lifetime.active else {
                        respond(PreviewImageResult(requestId: stamp, status: .stale)); return
                    }
                    self.pendingImages -= 1
                    guard images.active, !images.hasFolder || self.view.window?.isKeyWindow == true else {
                        if images.active { self.revokeFolderAccess() }
                        respond(PreviewImageResult(requestId: stamp, status: .stale)); return
                    }
                    if result.status == .accessDenied { self.imageAccessDenied = true }
                    if let image = result.dataURL {
                        // Count serialized bytes conservatively, including base64 overhead.
                        guard self.resourceBytes + image.utf8.count <= 32 * 1024 * 1024 else {
                            respond(PreviewImageResult(requestId: stamp, status: .budgetExceeded)); return
                        }
                        self.resourceBytes += image.utf8.count
                        self.imageCache[reference] = image
                    }
                    respond(result)
                }
            }
        default: reply(nil, "INVALID_MESSAGE")
        }
    }
    private func finish(_ error: Error?) {
        watchdog?.cancel(); watchdog = nil
        let callback = completion; completion = nil
        if callback != nil, error == nil { historyAdmission.committed = true; scheduleHistory() }
        if error != nil { historyWork?.cancel(); historyWork = nil; historyAdmission.committed = false; historySource = nil }
        if error != nil { discardImageSession() }
        if callback != nil, error != nil {
            logger.error("File preview did not complete")
            lifetime.cancel(); historyWork?.cancel(); historyWork = nil; historySource = nil; historyAdmission = PreviewHistoryAdmission(presented: presented)
            discardWeb(); discardPDF(); ready = false; text = nil; source = nil
        }
        // Every terminal cleanup is complete before this synchronous host call.
        // The callback may immediately prepare a new request on this controller.
        callback?(error)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === web else { decisionHandler(.cancel); return }
        let url = action.request.url
        let main = action.targetFrame?.isMainFrame == true
        let allowed = main ? (url?.scheme == "qf-quicklook" && url?.host == "preview" && url?.path == "/index.html" && url?.query == nil)
            : url?.absoluteString == "about:srcdoc"
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { if webView === web { finish(error) } }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { if webView === web { finish(error) } }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if webView === web { finish(PreviewFailure.renderer) } }
    override func viewDidDisappear() {
        super.viewDidDisappear()
        presented = false; historyWork?.cancel(); historyWork = nil; historyAdmission = PreviewHistoryAdmission()
        lifetime.cancel(); requestId = UUID().uuidString
        // Detach the old view and observations before notifying the host. A
        // reentrant prepare from its completion must own all replacement state.
        discardWeb(); discardPDF(); stopObservingEnvironment(); ready = false; source = nil; historySource = nil; text = nil
        discardImageSession(); resourceBytes = 0; pendingImages = 0
        finish(PreviewFailure.cancelled)
    }
}

// PDFKit receives bounded in-memory bytes, never a URL granting sibling access.
// Its editing permissions and action dispatcher are restricted independently.
final class ReadOnlyPreviewPDF: PDFDocument {
    override var allowsDocumentChanges: Bool { false }
    override var allowsDocumentAssembly: Bool { false }
    override var allowsCommenting: Bool { false }
    override var allowsFormFieldEntry: Bool { false }
}
struct PreviewPDFNode {
    let title: String
    let destination: PDFDestination?
    let page: Int?
    let depth: Int
    init(_ item: PDFOutline, document: PDFDocument, depth: Int) {
        title = String((item.label ?? "").prefix(512)); self.depth = depth
        if let dest = item.destination, let target = dest.page, target.document === document {
            destination = dest; page = document.index(for: target)
        } else { destination = nil; page = nil }
    }
}
struct PreviewPDFContent {
    let document: ReadOnlyPreviewPDF
    let nodes: [PreviewPDFNode]
    init(data: Data) throws {
        guard let document = ReadOnlyPreviewPDF(data: data), !document.isLocked,
              document.pageCount > 0, document.pageCount <= 10000 else { throw PreviewFailure.invalidFile }
        self.document = document
        var nodes = [PreviewPDFNode](), seen = Set<ObjectIdentifier>()
        func visit(_ outline: PDFOutline, depth: Int) {
            guard depth <= 64, nodes.count < 4096, seen.insert(ObjectIdentifier(outline)).inserted else { return }
            nodes.append(PreviewPDFNode(outline, document: document, depth: depth))
            for index in 0..<min(outline.numberOfChildren, 4096 - nodes.count) {
                guard nodes.count < 4096 else { break }
                if let child = outline.child(at: index) { visit(child, depth: depth + 1) }
            }
        }
        if let root = document.outlineRoot {
            for index in 0..<min(root.numberOfChildren, 4096) {
                guard nodes.count < 4096 else { break }
                if let child = root.child(at: index) { visit(child, depth: 1) }
            }
        }
        self.nodes = nodes
    }
}
final class SafePreviewPDFView: PDFView {
    var closeOverlay: (() -> Bool)?
    static func internalDestination(_ action: PDFAction, document: PDFDocument?) -> PDFDestination? {
        guard let document, let action = action as? PDFActionGoTo, action.destination.page?.document === document else { return nil }
        return action.destination
    }
    override func perform(_ action: PDFAction) {
        guard let destination = Self.internalDestination(action, document: document) else { return }
        go(to: destination) // No URI, launch, named, JavaScript or remote-file action.
    }
    override func menu(for event: NSEvent) -> NSMenu? { nil }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { if closeOverlay?() != true { nextResponder?.keyDown(with: event) }; return }
        super.keyDown(with: event)
    }
}
// Mirror the compact, full-bleed PDF rail in floating-outline.css. The rail is
// sampled; the table always retains every bookmark in document order.
final class PreviewPDFRail: NSButton {
    static let marker = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 1, green: 163/255, blue: 64/255, alpha: 1)
            : NSColor(srgbRed: 191/255, green: 88/255, blue: 0, alpha: 1)
    }
    private let nodeCount: Int
    private let topLevel: [Bool]
    var currentRow = -1 { didSet { if currentRow != oldValue { needsDisplay = true } } }
    var currentMark: Int { currentRow < 0 || nodeCount == 0 ? -1 : currentRow * topLevel.count / nodeCount }
    override var intrinsicContentSize: NSSize { NSSize(width: 16, height: 14 + 8 * topLevel.count) }
    init(nodes: [PreviewPDFNode]) {
        nodeCount = nodes.count
        let count = min(40, nodes.count)
        topLevel = (0..<count).map { nodes[($0 * nodes.count + count - 1) / count].depth == 1 }
        super.init(frame: .zero)
        isBordered = false
        title = ""
    }
    required init?(coder: NSCoder) { nil }
    override func keyDown(with event: NSEvent) {
        if [36, 76, 125].contains(event.keyCode) { performClick(nil); return }
        super.keyDown(with: event)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.controlBackgroundColor.withAlphaComponent(0.9).setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 8, yRadius: 8).fill()
        for (index, root) in topLevel.enumerated() {
            let active = currentMark == index
            (active ? Self.marker : NSColor.labelColor.withAlphaComponent(0.26)).setFill()
            let y = CGFloat(10 + 8 * index)
            let rect = NSRect(x: 3, y: isFlipped ? y : bounds.height - y - 2, width: root || active ? 10 : 6, height: 2)
            NSBezierPath(roundedRect: rect, xRadius: 1, yRadius: 1).fill()
        }
    }
}
private final class PreviewPDFRow: NSTableRowView {
    var hovered = false { didSet { needsDisplay = true } }
    var current = false { didSet { needsDisplay = true } }
    override func drawBackground(in dirtyRect: NSRect) {
        if hovered || isSelected {
            NSColor.labelColor.withAlphaComponent(0.07).setFill()
            NSBezierPath(roundedRect: bounds, xRadius: 9, yRadius: 9).fill()
        }
        (current ? PreviewPDFRail.marker : NSColor.secondaryLabelColor).setFill()
        let width: CGFloat = current ? 14 : 10
        let x = userInterfaceLayoutDirection == .rightToLeft ? bounds.width - width - 6 : 6
        NSBezierPath(roundedRect: NSRect(x: x, y: bounds.midY - 1, width: width, height: 2), xRadius: 1, yRadius: 1).fill()
    }
}
final class PreviewPDFOutline: NSTableView {
    var closeOverlay: (() -> Bool)?
    var activate: (() -> Void)?
    var keyboardNavigation = false
    var hoveredRow = -1 {
        didSet {
            guard hoveredRow != oldValue else { return }
            if oldValue >= 0 { (rowView(atRow: oldValue, makeIfNecessary: false) as? PreviewPDFRow)?.hovered = false }
            if hoveredRow >= 0 { (rowView(atRow: hoveredRow, makeIfNecessary: false) as? PreviewPDFRow)?.hovered = true }
        }
    }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { if closeOverlay?() != true { nextResponder?.keyDown(with: event) }; return }
        if [36, 49, 76].contains(event.keyCode) { activate?(); return }
        guard [115, 119, 125, 126].contains(event.keyCode) else { super.keyDown(with: event); return }
        keyboardNavigation = true
        let step = event.keyCode == 115 || event.keyCode == 125 ? 1 : -1
        var row = event.keyCode == 115 ? 0 : event.keyCode == 119 ? numberOfRows - 1 : selectedRow + step
        while (0..<numberOfRows).contains(row) {
            if delegate?.tableView?(self, shouldSelectRow: row) != false {
                selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
                scrollRowToVisible(row); return
            }
            row += step
        }
    }
}
// Keep dismissal inside the extension view. A click behind the outline must
// not also activate a PDF annotation or change the selected text.
final class PreviewPDFBackdrop: NSView {
    var dismiss: (() -> Void)?
    override func mouseDown(with event: NSEvent) { dismiss?() }
    override func rightMouseDown(with event: NSEvent) { dismiss?() }
}
final class PreviewPDFView: NSView, NSTableViewDataSource, NSTableViewDelegate {
    let pdfView = SafePreviewPDFView()
    let outline = PreviewPDFOutline()
    let panel = NSView()
    private let scroll = NSScrollView()
    private let backdrop = PreviewPDFBackdrop()
    let rail: PreviewPDFRail
    private let content: PreviewPDFContent
    private let hasChapters: Bool
    private var observer: NSObjectProtocol?
    private var hoverWork: DispatchWorkItem?
    private var disposed = false
    private var labels = [String: String]()
    init(frame: NSRect, content: PreviewPDFContent) {
        self.content = content
        rail = PreviewPDFRail(nodes: content.nodes)
        hasChapters = content.nodes.lazy.filter { $0.destination != nil }.prefix(2).count == 2
        super.init(frame: frame)
        pdfView.document = content.document; pdfView.autoScales = true; pdfView.displayMode = .singlePageContinuous
        addSubview(pdfView); addSubview(rail); addSubview(backdrop); addSubview(panel)
        backdrop.isHidden = true; panel.isHidden = true; rail.isHidden = true
        rail.target = self; rail.action = #selector(openFromRail)
        if hasChapters {
            addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseMoved, .mouseEnteredAndExited], owner: self))
        }
        panel.wantsLayer = true; panel.layer?.cornerRadius = 14
        panel.layer?.borderWidth = 1
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 14; shadow.shadowOffset = NSSize(width: 0, height: -3)
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.16)
        panel.shadow = shadow
        panel.addSubview(scroll)
        scroll.autohidesScrollers = true
        outline.addTableColumn(NSTableColumn(identifier: NSUserInterfaceItemIdentifier("outline")))
        outline.style = .plain; outline.headerView = nil; outline.selectionHighlightStyle = .none
        outline.rowHeight = 24; outline.intercellSpacing = .zero
        outline.dataSource = self; outline.delegate = self
        outline.target = self; outline.action = #selector(clickRow)
        outline.autoresizingMask = [.width]
        scroll.documentView = outline; scroll.hasVerticalScroller = true
        backdrop.dismiss = { [weak self] in self?.closeOutline() }
        pdfView.closeOverlay = { [weak self] in self?.closeOutline() ?? false }
        outline.closeOverlay = pdfView.closeOverlay
        outline.activate = { [weak self] in
            guard let self else { return }
            self.activate(row: self.outline.selectedRow)
        }
        observer = NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: pdfView, queue: .main) { [weak self] _ in self?.currentPageChanged() }
        updateEnvironment(); currentPageChanged(); needsLayout = true
    }
    required init?(coder: NSCoder) { nil }
    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }
    func dispose() {
        guard !disposed else { return }; disposed = true
        cancelHover()
        if let observer { NotificationCenter.default.removeObserver(observer) }; observer = nil
        backdrop.dismiss = nil; pdfView.closeOverlay = nil; outline.closeOverlay = nil; outline.activate = nil; pdfView.document = nil
        outline.delegate = nil; outline.dataSource = nil
    }
    private func cancelHover() { hoverWork?.cancel(); hoverWork = nil }
    override func mouseMoved(with event: NSEvent) {
        guard !disposed, hasChapters, !rail.isHidden, NSEvent.pressedMouseButtons == 0 else { return }
        let point = convert(event.locationInWindow, from: nil)
        if panel.isHidden {
            guard rail.frame.contains(point) else { cancelHover(); return }
            guard hoverWork == nil else { return }
            let work = DispatchWorkItem { [weak self] in self?.openOutline(keyboard: false) }
            hoverWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: work)
        } else if panel.frame.contains(point) {
            let row = outline.row(at: outline.convert(point, from: self))
            outline.hoveredRow = row >= 0 && content.nodes[row].destination != nil ? row : -1
        } else {
            leaveOutline()
        }
    }
    override func mouseExited(with event: NSEvent) { leaveOutline() }
    override func cancelOperation(_ sender: Any?) {
        if !closeOutline() { super.cancelOperation(sender) }
    }
    private func leaveOutline() {
        cancelHover()
        outline.hoveredRow = -1
        if !outline.keyboardNavigation { closeOutline() }
    }
    @objc private func openFromRail() {
        openOutline(keyboard: window?.currentEvent?.type != .leftMouseUp)
    }
    private func openOutline(keyboard: Bool) {
        cancelHover()
        guard !disposed, hasChapters, PreviewPresentation.isFull(bounds.size) else { return }
        outline.keyboardNavigation = keyboard
        backdrop.isHidden = false; panel.isHidden = false
        rail.setAccessibilityExpanded(true)
        currentPageChanged()
        let row = rail.currentRow >= 0 ? rail.currentRow : content.nodes.firstIndex { $0.destination != nil }!
        if keyboard { outline.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false) }
        else { outline.deselectAll(nil) }
        let clip = scroll.contentView
        var viewport = clip.bounds
        viewport.origin.y = outline.rect(ofRow: row).midY - viewport.height / 2
        clip.scroll(to: clip.constrainBoundsRect(viewport).origin)
        scroll.reflectScrolledClipView(clip)
        if keyboard { window?.makeFirstResponder(outline) }
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let reveal = CABasicAnimation(keyPath: "opacity")
            reveal.fromValue = 0; reveal.toValue = 1; reveal.duration = 0.12
            panel.layer?.add(reveal, forKey: "reveal")
        }
    }
    @discardableResult private func closeOutline() -> Bool {
        cancelHover()
        guard !panel.isHidden else { return false }
        if window?.firstResponder === outline { window?.makeFirstResponder(rail.isHidden ? pdfView : rail) }
        outline.keyboardNavigation = false; outline.hoveredRow = -1
        backdrop.isHidden = true; panel.isHidden = true
        rail.setAccessibilityExpanded(false)
        return true
    }
    override func layout() {
        super.layout()
        pdfView.frame = bounds
        let available = hasChapters && PreviewPresentation.isFull(bounds.size)
        rail.isHidden = !available; rail.isEnabled = available
        guard available else { closeOutline(); return }
        backdrop.frame = bounds
        let top = bounds.height - 14
        let size = rail.intrinsicContentSize
        rail.frame = NSRect(x: 4, y: top - size.height, width: size.width, height: size.height)
        let rowsHeight = CGFloat(content.nodes.count) * outline.rowHeight
        let height = min(460, bounds.height - 26, rowsHeight + 10)
        panel.frame = NSRect(x: rail.frame.minX, y: top - height, width: 320, height: height)
        scroll.frame = panel.bounds.insetBy(dx: 5, dy: 5)
        outline.tableColumns.first?.width = scroll.contentSize.width
        outline.setFrameSize(NSSize(width: scroll.contentSize.width, height: rowsHeight))
    }
    func updateEnvironment() {
        // Generated from the existing 14 shared catalogs at build time. Never reads app preferences.
        labels = PreviewPDFLabels.resolve(bundle: Bundle(for: PreviewViewController.self), languages: PreviewEnvironment.capture(self).preferredLanguages)
        let label = labels["quicklook.outline"] ?? "Toggle outline"
        rail.setAccessibilityLabel(label)
        rail.setAccessibilityExpanded(!panel.isHidden)
        rail.needsDisplay = true
        effectiveAppearance.performAsCurrentDrawingAppearance {
            panel.layer?.borderColor = NSColor.separatorColor.cgColor
            panel.layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
        }
        outline.setAccessibilityLabel(labels["outline.title"] ?? "Document outline")
        outline.userInterfaceLayoutDirection = labels["direction"] == "rtl" ? .rightToLeft : .leftToRight
        outline.reloadData()
    }
    func numberOfRows(in tableView: NSTableView) -> Int { content.nodes.count }
    func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool { content.nodes[row].destination != nil }
    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let view = PreviewPDFRow()
        view.userInterfaceLayoutDirection = tableView.userInterfaceLayoutDirection
        view.current = row == rail.currentRow
        view.hovered = row == outline.hoveredRow
        return view
    }
    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let node = content.nodes[row]
        let cell = NSTableCellView()
        let field = NSTextField(labelWithString: node.title.isEmpty ? labels["outline.untitled"] ?? "Untitled heading" : node.title)
        field.font = .systemFont(ofSize: 13, weight: row == rail.currentRow ? .semibold : .regular)
        field.lineBreakMode = .byTruncatingTail; field.textColor = node.destination == nil ? .secondaryLabelColor : .labelColor
        field.toolTip = field.stringValue
        let rtl = tableView.userInterfaceLayoutDirection == .rightToLeft
        field.alignment = rtl ? .right : .left
        cell.textField = field; cell.addSubview(field)
        field.translatesAutoresizingMaskIntoConstraints = false
        let inset = CGFloat(28 + (min(node.depth, 8) - 1) * 12)
        NSLayoutConstraint.activate([
            field.leftAnchor.constraint(equalTo: cell.leftAnchor, constant: rtl ? 12 : inset),
            field.rightAnchor.constraint(equalTo: cell.rightAnchor, constant: rtl ? -inset : -12),
            field.centerYAnchor.constraint(equalTo: cell.centerYAnchor)
        ])
        return cell
    }
    @objc private func clickRow() { activate(row: outline.clickedRow) }
    private func activate(row: Int) {
        guard !disposed, !panel.isHidden, PreviewPresentation.isFull(bounds.size),
              content.nodes.indices.contains(row), let destination = content.nodes[row].destination else { return }
        closeOutline()
        window?.makeFirstResponder(pdfView)
        // Keep PDFKit in charge of destination coordinates and zoom. Animate
        // its native viewport, without a second page mapping or scroll timer.
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            pdfView.go(to: destination)
        } else {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.24
                context.allowsImplicitAnimation = true
                pdfView.go(to: destination)
            }
        }
    }
    private func currentPageChanged() {
        guard !disposed, hasChapters, let page = pdfView.currentPage else { return }
        let index = content.document.index(for: page)
        var current = -1, nearest = -1
        for (row, node) in content.nodes.enumerated() {
            if let target = node.page, target <= index, target >= nearest { current = row; nearest = target }
        }
        guard rail.currentRow != current else { return }
        let previous = rail.currentRow
        rail.currentRow = current
        for row in [previous, current] where row >= 0 {
            let active = row == current
            (outline.rowView(atRow: row, makeIfNecessary: false) as? PreviewPDFRow)?.current = active
            let cell = outline.view(atColumn: 0, row: row, makeIfNecessary: false) as? NSTableCellView
            cell?.textField?.font = .systemFont(ofSize: 13, weight: active ? .semibold : .regular)
        }
    }
}
enum PreviewPDFLabels {
    static func resolve(bundle: Bundle, languages: [String]) -> [String: String] {
        guard let url = bundle.resourceURL?.appendingPathComponent("pdf-labels.json"),
              let bytes = try? PreviewFiles.read(url, limit: 256 * 1024),
              let data = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              let catalogs = data["messages"] as? [String: [String: String]] else { return [:] }
        let aliases = data["aliases"] as? [String: String] ?? [:]
        for language in languages {
            var parts = language.split(separator: "-").map(String.init)
            guard let first = parts.first else { continue }; parts[0] = aliases[first.lowercased()] ?? first.lowercased()
            let canonical = parts.joined(separator: "-")
            let locale = Locale(identifier: canonical)
            let lang = locale.language.languageCode?.identifier ?? parts[0]
            let candidate: String
            if lang == "zh" { candidate = locale.language.script?.identifier == "Hant" || (locale.language.script == nil && ["TW", "HK", "MO"].contains(locale.region?.identifier ?? "")) ? "zh-Hant" : "zh-Hans" }
            else if lang == "pt" { candidate = "pt-BR" } else { candidate = lang }
            if var labels = catalogs[candidate] { labels["direction"] = candidate == "ar" ? "rtl" : "ltr"; return labels }
        }
        return catalogs["en"] ?? [:]
    }
}

// A successful full preview schedules one small private-container record. Never
// launches the app, posts document data to a page, or edits the app's session.
// IO starts after the body is committed and does not delay the host callback.
enum PreviewHistory {
    private static let queue = DispatchQueue(label: "dev.quickfile.preview-history", qos: .utility)
    private static let pendingLock = NSLock()
    private static var pending = 0
    private static let log = Logger(subsystem: "dev.quickfile.reader.quicklook.markdown", category: "preview-history")
    static func record(_ source: PreviewHistorySource) {
        // Component probes and alternate test identities cannot write real history.
        guard Bundle.main.bundleIdentifier == "dev.quickfile.reader.quicklook.markdown" else { return }
        pendingLock.lock()
        guard pending < 8 else { pendingLock.unlock(); log.error("Preview inbox queue full"); return }
        pending += 1; pendingLock.unlock()
        queue.async {
            defer { pendingLock.lock(); pending -= 1; pendingLock.unlock() }
            do {
                let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                    .appendingPathComponent("QuickFile/PreviewInbox-v1", isDirectory: true)
                try write(source, inbox: root)
                log.info("Preview inbox record committed")
            } catch { log.error("Preview inbox record failed: \(String(describing: error), privacy: .public)") }
        }
    }
    // Explicit destination is used only by standalone filesystem regression tests.
    static func write(_ source: PreviewHistorySource, inbox: URL) throws {
        guard source.path.hasPrefix("/"), ["md", "markdown", "pdf"].contains((source.path as NSString).pathExtension.lowercased()), source.path.utf8.count <= 4096 else { throw PreviewFailure.invalidFile }
        try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let dir = inbox.withUnsafeFileSystemRepresentation { Darwin.open($0!, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW) }
        guard dir >= 0 else { throw PreviewFailure.forbiddenResource }
        defer { Darwin.close(dir) }
        var info = stat()
        guard fstat(dir, &info) == 0, info.st_uid == geteuid(), info.st_mode & 0o077 == 0 else { throw PreviewFailure.forbiddenResource }
        let lock = openat(dir, ".lock", O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0o600)
        guard lock >= 0 else { throw PreviewFailure.forbiddenResource }
        defer { Darwin.close(lock) }
        guard fstat(lock, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == geteuid(), info.st_mode & 0o077 == 0, info.st_nlink == 1 else { throw PreviewFailure.forbiddenResource }
        var locked = false
        for _ in 0..<50 { if flock(lock, LOCK_EX | LOCK_NB) == 0 { locked = true; break }; usleep(1000) }
        guard locked else { throw PreviewFailure.renderer }
        defer { flock(lock, LOCK_UN) }
        guard let stream = fdopendir(dup(dir)) else { throw PreviewFailure.forbiddenResource }
        defer { closedir(stream) }
        var files: [String] = []
        while let entry = readdir(stream) {
            let name = withUnsafePointer(to: &entry.pointee.d_name) { ptr in
                ptr.withMemoryRebound(to: CChar.self, capacity: Int(MAXNAMLEN) + 1) { String(cString: $0) }
            }
            if name == "." || name == ".." { continue }
            files.append(name)
            guard files.count <= 130 else { throw PreviewFailure.tooLarge }
        }
        let records = files.filter { $0.hasSuffix(".json") }
        // Coalesce repeated previews while an event is still pending.
        for name in records {
            let fd = openat(dir, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK)
            guard fd >= 0 else { continue }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            defer { try? handle.close() }
            var meta = stat()
            if fstat(fd, &meta) == 0, meta.st_mode & S_IFMT == S_IFREG, meta.st_size <= 8192,
               let data = try handle.read(upToCount: 8193), let item = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               item["path"] as? String == source.path, item["device"] as? String == source.device, item["inode"] as? String == source.inode { return }
        }
        guard records.count < 128 else { throw PreviewFailure.tooLarge }
        let id = UUID().uuidString.lowercased(), temporary = ".\(id).tmp", destination = "\(id).json"
        let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "eventId": id, "path": source.path,
            "device": source.device, "inode": source.inode, "createdAt": UInt64(Date().timeIntervalSince1970 * 1000)])
        guard data.count <= 8192 else { throw PreviewFailure.tooLarge }
        let fd = openat(dir, temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw PreviewFailure.forbiddenResource }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close(); unlinkat(dir, temporary, 0) }
        try handle.write(contentsOf: data); try handle.synchronize()
        guard renameat(dir, temporary, dir, destination) == 0, fsync(dir) == 0 else { throw PreviewFailure.forbiddenResource }
    }
}
