import Foundation
import Vision

let root = URL(fileURLWithPath: CommandLine.arguments[1])
let expected = ["QF040 Preview Marker", "The installed Quick Look extension should render this body.", "DMG", "checked"]
var results = [[String: Any]]()
for index in 0...1 {
    let file = root.appendingPathComponent("system-\(index).png")
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US"]
    try VNImageRequestHandler(url: file).perform([request])
    let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    results.append(["image": file.lastPathComponent, "recognizedText": text,
                    "missing": expected.filter { !text.localizedCaseInsensitiveContains($0) }])
}
let result = try JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys])
try result.write(to: root.appendingPathComponent("recognized-text.json"))
if results.contains(where: { !($0["missing"] as! [String]).isEmpty }) { exit(1) }
