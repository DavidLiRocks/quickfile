import AppKit
import WebKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 768), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
window.title = "Bare WK Baseline"
let webView = WKWebView(frame: window.contentView!.bounds, configuration: WKWebViewConfiguration())
webView.autoresizingMask = [.width, .height]
window.contentView!.addSubview(webView)
let menu = NSMenu()
let appMenu = NSMenu()
let item = NSMenuItem()
item.submenu = appMenu
menu.addItem(item)
appMenu.addItem(withTitle: "Quit Bare WK Baseline", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
app.mainMenu = menu
webView.loadHTMLString("<!doctype html><html><body><h1>Bare WK Baseline</h1><button>Empty local shell</button></body></html>", baseURL: nil)
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
app.run()
