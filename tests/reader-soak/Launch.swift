import AppKit

// A URL-targeted, fresh instance only. Keep the synthetic library out of
// Recent Items and never use global input, default handlers or process names.
let args = CommandLine.arguments
let bundle = URL(fileURLWithPath: args[1]).standardizedFileURL
let root = URL(fileURLWithPath: args[2], isDirectory: true)
let trace = URL(fileURLWithPath: args[3], isDirectory: true)
guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
      session[kCGSessionOnConsoleKey as String] as? Bool == true,
      session["CGSSessionScreenIsLocked"] as? Bool != true else {
    print("Run the reader diagnostic on an unlocked desktop")
    exit(75)
}
let home = root.appendingPathComponent("home", isDirectory: true)
try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
guard let id = Bundle(url: bundle)?.bundleIdentifier, id.hasPrefix("dev.quickfile.soak.x"),
      root.lastPathComponent.hasPrefix("reader-soak-"),
      trace.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL,
      NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty else { exit(2) }
let config = NSWorkspace.OpenConfiguration()
config.createsNewApplicationInstance = true
config.addsToRecentItems = false
config.activates = true
config.arguments = ["--quickfile-observe-root", trace.path]
config.environment = ["TMPDIR": root.path + "/", "HOME": home.path,
    "CFFIXED_USER_HOME": home.path, "QF_SOAK_PLAN": args[4]]
let files = args.dropFirst(5).map { URL(fileURLWithPath: $0) }
guard files.allSatisfy({ $0.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL }) else { exit(3) }
var process: NSRunningApplication?
func launched(_ app: NSRunningApplication?, _ error: Error?) {
    guard let app, app.bundleIdentifier == id, app.bundleURL?.standardizedFileURL == bundle else {
        print("Launch failed", String(describing: error))
        exit(4)
    }
    process = app
}
if files.isEmpty {
    NSWorkspace.shared.openApplication(at: bundle, configuration: config, completionHandler: launched)
} else {
    NSWorkspace.shared.open(files, withApplicationAt: bundle, configuration: config, completionHandler: launched)
}
while process?.isTerminated != true { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
print("Closed", process!.processIdentifier)
