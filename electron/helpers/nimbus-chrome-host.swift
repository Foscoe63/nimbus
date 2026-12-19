// Nimbus Chrome native-messaging host: bridges Chrome extension messages to the local
// Nimbus Chrome bridge HTTP queue. Compiled by scripts/build-helpers.cjs; no Node runtime
// (and no ELECTRON_RUN_AS_NODE) is required.
import Foundation

let homeDir = ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
let configPath = homeDir + "/.nimbus/chrome-bridge.json"
let writeLock = NSLock()

func readConfig() -> (port: Int, token: String)? {
    guard let data = FileManager.default.contents(atPath: configPath),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let port = obj["port"] as? Int, port > 0,
          let token = obj["token"] as? String, !token.isEmpty else { return nil }
    return (port, token)
}

func postJSON(route: String, body: Any?, token: String, port: Int) -> Data? {
    guard let url = URL(string: "http://127.0.0.1:\(port)\(route)") else { return nil }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.timeoutInterval = 5
    req.setValue(token, forHTTPHeaderField: "x-nimbus-token")
    if let body = body {
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json", forHTTPHeaderField: "content-type")
    } else {
        req.httpBody = Data()
    }
    let sem = DispatchSemaphore(value: 0)
    let box = NSMutableData()
    let task = URLSession.shared.dataTask(with: req) { data, _, _ in
        if let data = data { box.append(data) }
        sem.signal()
    }
    task.resume()
    _ = sem.wait(timeout: .now() + 7)
    return box as Data
}

func sendMessage(_ obj: Any) {
    guard let body = try? JSONSerialization.data(withJSONObject: obj) else { return }
    let len = UInt32(body.count)
    var frame = Data()
    frame.append(contentsOf: [UInt8(len & 0xff), UInt8((len >> 8) & 0xff), UInt8((len >> 16) & 0xff), UInt8((len >> 24) & 0xff)])
    frame.append(body)
    writeLock.lock()
    defer { writeLock.unlock() }
    FileHandle.standardOutput.write(frame)
}

let pollQueue = DispatchQueue(label: "app.nimbus.chrome.poll")
pollQueue.async {
    while true {
        if let cfg = readConfig(),
           let data = postJSON(route: "/poll", body: nil, token: cfg.token, port: cfg.port),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           obj["id"] != nil {
            sendMessage(obj)
        }
        usleep(250_000)
    }
}

// Chrome native messaging framing on stdin/stdout: 4-byte little-endian length + UTF-8 JSON.
var buffer = Data()
let stdin = FileHandle.standardInput
while true {
    let chunk = stdin.availableData
    if chunk.isEmpty { break }
    buffer.append(chunk)
    while buffer.count >= 4 {
        let b0 = UInt32(buffer[buffer.startIndex])
        let b1 = UInt32(buffer[buffer.startIndex + 1])
        let b2 = UInt32(buffer[buffer.startIndex + 2])
        let b3 = UInt32(buffer[buffer.startIndex + 3])
        let len = Int(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
        if buffer.count < 4 + len { break }
        let body = buffer.subdata(in: (buffer.startIndex + 4)..<(buffer.startIndex + 4 + len))
        buffer.removeSubrange(buffer.startIndex..<(buffer.startIndex + 4 + len))
        if let msg = try? JSONSerialization.jsonObject(with: body), let cfg = readConfig() {
            _ = postJSON(route: "/result", body: msg, token: cfg.token, port: cfg.port)
        }
    }
}