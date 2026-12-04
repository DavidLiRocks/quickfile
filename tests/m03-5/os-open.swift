// External LaunchServices input only. No AX, injected JavaScript or app IPC.
import AppKit
import Foundation
let arguments = CommandLine.arguments
if arguments.count < 3 { fputs("usage: os-open APP PATHS_JSON [new]\n", stderr); exit(2) }
let app = URL(fileURLWithPath: arguments[1])
if arguments[2] == "--state" {
    let matches=NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.standardizedFileURL == app.standardizedFileURL }
    let state: [String: Any] = ["frontmostBundleIdentifier":NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "none", "ownedApplications":matches.map { ["pid":Int($0.processIdentifier),"active":$0.isActive,"hidden":$0.isHidden] as [String:Any] }]
    print(String(data:try JSONSerialization.data(withJSONObject:state,options:[.sortedKeys]),encoding:.utf8)!)
    exit(0)
}
if arguments[2] == "--terminate" {
    let matches = NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.standardizedFileURL == app.standardizedFileURL }
    if matches.count != 1 { fputs("owned app match is not unique\n", stderr); exit(4) }
    print("{\"terminationRequested\":\(matches[0].terminate()),\"pid\":\(matches[0].processIdentifier)}")
    exit(0)
}
let raw = try Data(contentsOf: URL(fileURLWithPath: arguments[2]))
let paths = try JSONDecoder().decode([String].self, from: raw)
if paths.count > 10000 { fputs("driver bound exceeded\n", stderr); exit(2) }
let urls = paths.map { URL(fileURLWithPath: $0) }
let configuration = NSWorkspace.OpenConfiguration()
configuration.activates = true
configuration.createsNewApplicationInstance = arguments.count > 3 && arguments[3] == "new"
let started = DispatchTime.now().uptimeNanoseconds
var finished = false
var resultCode: Int32 = 0
let completed: (NSRunningApplication?, Error?) -> Void = { running, error in
    let result: [String: Any] = ["driver": "external-NSWorkspace-open-URLs", "inputs": urls.count,
        "startedUptimeNs": String(started), "callbackUptimeNs": String(DispatchTime.now().uptimeNanoseconds),
        "callbackIsBodyEndpoint": false, "activationAccepted": running?.activate(options: [.activateAllWindows]) ?? false, "pid": running.map { Int($0.processIdentifier) } ?? 0,
        "error": error.map { String(describing: $0) } ?? NSNull()]
    if let data = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) { print(text) }
    if error != nil { resultCode = 1 }
    finished = true
}
if urls.isEmpty { NSWorkspace.shared.openApplication(at: app, configuration: configuration, completionHandler: completed) }
else { NSWorkspace.shared.open(urls, withApplicationAt: app, configuration: configuration, completionHandler: completed) }
let deadline = Date().addingTimeInterval(60)
while !finished && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
if !finished { fputs("LaunchServices callback timeout\n", stderr); exit(3) }
exit(resultCode)
