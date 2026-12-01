// Test-only native key delivery to the isolated app process.
import ApplicationServices
import Foundation
guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]) else { exit(2) }
guard AXIsProcessTrusted() else { print("ACCESSIBILITY_UNAVAILABLE"); exit(3) }
for down in [true, false] {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: down) else { exit(4) }
    event.postToPid(pid)
}
print("ESCAPE_POSTED_TO_TEST_PID")
