import AppKit
import WebKit
import UserNotifications
import ServiceManagement
import Carbon
import Darwin
import CryptoKit
import UniformTypeIdentifiers

private let serviceURL = URL(string: "http://127.0.0.1:43917")!
private let projectRoot: URL = {
    if let envPath = ProcessInfo.processInfo.environment["CLEF_PROJECT_ROOT"], !envPath.isEmpty {
        return URL(fileURLWithPath: envPath)
    }
    if let bundled = Bundle.main.resourceURL?.appendingPathComponent("clef"),
       FileManager.default.fileExists(atPath: bundled.appendingPathComponent("monitor/launch.mjs").path) {
        return bundled
    }
    if let plistPath = Bundle.main.object(forInfoDictionaryKey: "ClefProjectRoot") as? String, !plistPath.isEmpty {
        return URL(fileURLWithPath: plistPath)
    }
    return Bundle.main.bundleURL.deletingLastPathComponent()
}()
private let dataRoot: URL = {
    if let envPath = ProcessInfo.processInfo.environment["CLEF_HOME"], !envPath.isEmpty {
        return URL(fileURLWithPath: envPath)
    }
    return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".clef")
}()
private let bundleID = "com.clef.desktop"
private let activationName = Notification.Name("com.clef.desktop.activate")

private func logStartupTiming(_ stage: String, since started: TimeInterval, _ details: [String: Any] = [:]) {
    guard ProcessInfo.processInfo.environment["CLEF_STARTUP_TIMING"] == "1" else { return }
    var record = details
    record["at"] = ISO8601DateFormatter().string(from: Date())
    record["pid"] = ProcessInfo.processInfo.processIdentifier
    record["stage"] = stage
    record["durationMs"] = ((ProcessInfo.processInfo.systemUptime - started) * 100_000).rounded() / 100
    guard var data = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]) else { return }
    data.append(0x0a)
    let directory = dataRoot.appendingPathComponent("state/logs")
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let fd = Darwin.open(directory.appendingPathComponent("startup-timing.log").path, O_WRONLY | O_CREAT | O_APPEND, S_IRUSR | S_IWUSR)
    guard fd >= 0 else { return }
    defer { Darwin.close(fd) }
    data.withUnsafeBytes { bytes in _ = Darwin.write(fd, bytes.baseAddress, bytes.count) }
}

private func shellQuote(_ value: String) -> String {
    "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

private func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
}

private func deepLinkSessionID(_ url: URL) -> String? {
    guard ["clef", "agentbridge"].contains(url.scheme?.lowercased() ?? ""), url.host == "session",
          let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.user == nil, parts.password == nil, parts.port == nil,
          parts.query == nil, parts.fragment == nil,
          matches(parts.percentEncodedPath, "^/[0-9a-fA-F-]{8,64}$") else { return nil }
    return String(parts.percentEncodedPath.dropFirst())
}

private func trustedURL(_ url: URL?) -> Bool {
    guard let url = url else { return false }
    if url.absoluteString == "about:blank" { return true }
    return url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host ?? "") && url.port == 43917
}

private func openExternal(_ url: URL?) {
    guard let url = url, ["https", "http"].contains(url.scheme?.lowercased() ?? ""), !trustedURL(url) else { return }
    NSWorkspace.shared.open(url)
}

private struct NodeRuntime {
    let url: URL
    let environment: [String: String]
}

private enum DesktopError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self { case .message(let text): return text }
    }
}

private func run(_ executable: URL, _ arguments: [String], environment: [String: String], timeout: Double, stopAtMarkers: Bool = false) throws -> String {
    let process = Process(), output = Pipe(), errors = Pipe(), done = DispatchSemaphore(value: 0)
    process.executableURL = executable
    process.arguments = arguments
    process.environment = environment
    process.currentDirectoryURL = projectRoot
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output
    process.standardError = errors
    process.terminationHandler = { _ in done.signal() }
    try process.run()
    let pid = process.processIdentifier
    if getpgid(pid) != pid { _ = setpgid(pid, pid) }
    let ownGroup = getpgid(pid) == pid
    defer {
        if ownGroup { kill(-pid, SIGKILL) }
        else if process.isRunning { kill(pid, SIGKILL) }
        output.fileHandleForReading.closeFile(); errors.fileHandleForReading.closeFile()
    }
    var descriptors = [output.fileHandleForReading.fileDescriptor, errors.fileHandleForReading.fileDescriptor].map { fd -> pollfd in
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        return pollfd(fd: fd, events: Int16(POLLIN | POLLHUP), revents: 0)
    }
    var captured = [Data(), Data()], buffer = [UInt8](repeating: 0, count: 16 * 1024)
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    var completed = false, completedAt = 0.0
    while true {
        _ = poll(&descriptors, nfds_t(descriptors.count), 25)
        for index in descriptors.indices where descriptors[index].fd >= 0 && descriptors[index].revents != 0 {
            let count = buffer.withUnsafeMutableBytes { Darwin.read(descriptors[index].fd, $0.baseAddress, $0.count) }
            if count > 0 { captured[index].append(contentsOf: buffer.prefix(count)) }
            else if count == 0 || (errno != EAGAIN && errno != EINTR) { descriptors[index].fd = -1 }
        }
        if stopAtMarkers && String(decoding: captured[0], as: UTF8.self).components(separatedBy: "\0MARK\0").count >= 3 {
            return String(decoding: captured[0], as: UTF8.self)
        }
        let now = ProcessInfo.processInfo.systemUptime
        if !completed && done.wait(timeout: .now()) == .success { completed = true; completedAt = now }
        // SIGCHLD can interrupt poll before the final pipe bytes are observed.
        // Drain to EOF or the existing grace deadline, including inherited pipes.
        if completed && (descriptors.allSatisfy({ $0.fd < 0 }) || now - completedAt > 0.2) { break }
        if now >= deadline { throw DesktopError.message("启动命令超时") }
    }
    let text = String(decoding: captured[0], as: UTF8.self)
    let errorText = String(decoding: captured[1], as: UTF8.self)
    guard process.terminationStatus == 0 else { throw DesktopError.message(String(errorText.suffix(2000))) }
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func environmentWithProxy(_ environment: [String: String]) -> [String: String] {
    var env = environment
    func append(_ value: String?, _ other: String?) -> String {
        let base = value ?? other ?? ""
        var seen = Set(base.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
        let extra = ((other ?? "").components(separatedBy: ",") + ["127.0.0.1", "localhost"]).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && seen.insert($0).inserted }
        return ([base] + extra).filter { !$0.isEmpty }.joined(separator: ",")
    }
    env["NODE_USE_ENV_PROXY"] = "1"
    env["NO_PROXY"] = append(environment["NO_PROXY"], environment["no_proxy"])
    env["no_proxy"] = append(environment["no_proxy"], environment["NO_PROXY"])
    return env
}

private func loginRuntimeEnvironment(_ shell: String, environment: [String: String]) throws -> [String: String] {
    var env = environment; env["CLEF_SHELL_PROBE"] = "1"
    let prefix = ["zsh", "bash", "sh", "ksh"].contains(URL(fileURLWithPath: shell).lastPathComponent) ? "(trap - DEBUG) 2>/dev/null && trap - DEBUG; " : ""
    let output = try run(URL(fileURLWithPath: shell), ["-ilc", prefix + "printf '\\0MARK\\0'; /usr/bin/env -0; printf '\\0MARK\\0'"], environment: env, timeout: 10, stopAtMarkers: true)
    let parts = output.components(separatedBy: "\0MARK\0")
    guard parts.count >= 3 else { throw DesktopError.message("登录 shell 环境检测失败") }
    var values: [String: String] = [:]
    for part in parts[1].components(separatedBy: "\0") {
        guard let at = part.firstIndex(of: "=") else { continue }
        let key = String(part[..<at])
        if ["PATH", "__MISE_DIFF", "FNM_MULTISHELL_PATH", "NODEJS_ORG_MIRROR", "NVM_NODEJS_ORG_MIRROR"].contains(key) { values[key] = String(part[part.index(after: at)...]) }
    }
    return values
}
private var cachedNodeMirrors: [String: String] = [:]

// BEGIN NODE RUNTIME LOGIC — also compiled by the isolated runtime selftest.
private func nodeVersionParts(_ value: String) -> [Int] {
    String(value.drop(while: { $0 == "v" })).split(separator: ".").prefix(3).map { Int($0) ?? 0 }
}

private func supportedNode(_ value: String) -> Bool {
    let parts = nodeVersionParts(value)
    return parts.count == 3 && (parts[0] > 22 || (parts[0] == 22 && parts[1] >= 13))
}

private struct NodeRelease: Decodable {
    let version: String
    let files: [String]
    let lts: String?
    enum CodingKeys: String, CodingKey { case version, files, lts }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        version = try values.decode(String.self, forKey: .version)
        files = try values.decode([String].self, forKey: .files)
        lts = try? values.decode(String.self, forKey: .lts)
    }
}

private func latestNodeLTS(_ data: Data, arch: String) throws -> NodeRelease {
    let entries = try JSONDecoder().decode([NodeRelease].self, from: data)
    guard let entry = entries.first(where: { matches($0.version, "^v[0-9]+\\.[0-9]+\\.[0-9]+$") && !($0.lts ?? "").isEmpty && $0.files.contains("osx-\(arch)-tar") && supportedNode($0.version) }) else {
        throw DesktopError.message("未找到支持本机架构的 Node.js LTS（需要 ≥22.13）")
    }
    return entry
}

private func nodeChecksum(_ text: String, filename: String) throws -> String {
    for line in text.split(separator: "\n") {
        let fields = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
        if fields.count == 2 && fields[1] == filename && fields[0].count == 64 && fields[0].allSatisfy({ $0.isHexDigit }) { return fields[0].lowercased() }
    }
    throw DesktopError.message("官方校验清单中没有 \(filename)")
}

private func removeOldNodeRuntimes(_ root: URL) {
    let fm = FileManager.default
    let current = root.appendingPathComponent("current").resolvingSymlinksInPath().standardizedFileURL
    for directory in (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey])) ?? [] {
        guard directory.lastPathComponent.hasPrefix("v"),
              directory.resolvingSymlinksInPath().standardizedFileURL.path != current.path,
              (try? directory.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { continue }
        try? fm.removeItem(at: directory)
    }
}
// END NODE RUNTIME LOGIC

private let nodeArchitecture: String = {
    #if arch(arm64)
    return "arm64"
    #else
    return "x64"
    #endif
}()
private let nodeRuntimeRoot = dataRoot.appendingPathComponent("runtime")

private func selectNode() throws -> NodeRuntime {
    let started = ProcessInfo.processInfo.systemUptime
    defer { logStartupTiming("desktop.selectNode", since: started) }
    let fm = FileManager.default, home = fm.homeDirectoryForCurrentUser
    let versions = home.appendingPathComponent(".nvm/versions/node")
    let names = ((try? fm.contentsOfDirectory(atPath: versions.path)) ?? []).sorted {
        nodeVersionParts($1).lexicographicallyPrecedes(nodeVersionParts($0))
    }
    let managed = nodeRuntimeRoot.appendingPathComponent("current/bin/node")
    var candidates = names.map { versions.appendingPathComponent($0).appendingPathComponent("bin/node") }
    candidates += ["/opt/homebrew/bin/node", "/opt/homebrew/opt/node@22/bin/node", "/usr/local/bin/node"].map { URL(fileURLWithPath: $0) }
    candidates += (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map { URL(fileURLWithPath: String($0)).appendingPathComponent("node") }
    // Development checkouts keep using the system runtime first.
    let standalone = Bundle.main.resourceURL?.appendingPathComponent("clef").path == projectRoot.path
    if standalone { candidates.insert(managed, at: 0) }
    var checked = Set<String>()
    func probe(_ candidate: URL, shellEnv: [String: String] = [:]) -> NodeRuntime? {
        guard checked.insert(candidate.path + (shellEnv.isEmpty ? "" : "\0login")).inserted, fm.isExecutableFile(atPath: candidate.path) else { return nil }
        var env = environmentWithProxy(ProcessInfo.processInfo.environment)
        for key in ["__MISE_DIFF", "FNM_MULTISHELL_PATH"] { if let value = shellEnv[key] { env[key] = value } }
        if let path = shellEnv["PATH"], !path.isEmpty { env["PATH"] = path }
        let required = ["/opt/homebrew/bin", "/usr/local/bin", home.appendingPathComponent(".local/bin").path, "/usr/bin", "/bin", "/usr/sbin", "/sbin", candidate.deletingLastPathComponent().path]
        var paths: [String] = []
        for path in (env["PATH"] ?? "").split(separator: ":").map(String.init) + required where !paths.contains(path) { paths.append(path) }
        env["PATH"] = paths.joined(separator: ":")
        env["CLEF_APP_PATH"] = Bundle.main.bundleURL.path
        env["CLEF_NODE_PATH"] = candidate.path
        let probeStarted = ProcessInfo.processInfo.systemUptime
        let version = try? run(candidate, ["-p", "process.versions.node"], environment: env, timeout: 10)
        let supported = version.map(supportedNode) ?? false
        logStartupTiming("desktop.nodeProbe", since: probeStarted, ["candidate": candidate.path, "version": version ?? "", "supported": supported])
        if supported { return NodeRuntime(url: candidate, environment: env) }
        return nil
    }
    for candidate in candidates { if let result = probe(candidate) { return result } }
    // Only consult the login shell when ordinary candidates did not work.
    let env = ProcessInfo.processInfo.environment
    let shell = env["SHELL"].flatMap { $0.isEmpty ? nil : $0 } ?? (getpwuid(getuid())?.pointee.pw_shell.map { String(cString: $0) } ?? "/bin/zsh")
    if let values = try? loginRuntimeEnvironment(shell, environment: env) {
        cachedNodeMirrors = values.filter { ["NODEJS_ORG_MIRROR", "NVM_NODEJS_ORG_MIRROR"].contains($0.key) && !$0.value.isEmpty }
        for dir in (values["PATH"] ?? "").split(separator: ":") {
            if let result = probe(URL(fileURLWithPath: String(dir)).appendingPathComponent("node"), shellEnv: values) { return result }
        }
    }
    if !standalone, let result = probe(managed) { return result }
    throw DesktopError.message("未找到 Node.js 22.13 或更新版本，或已有 Node 版本过低。")
}

private final class NodeDownloadResult {
    let done = DispatchSemaphore(value: 0)
    var data = Data()
    var response: URLResponse?
    var error: Error?
}

private final class NodeInstaller: NSObject, URLSessionDownloadDelegate {
    private let stateLock = NSLock()
    private var task: URLSessionTask?
    private var downloads: [Int: (destination: URL, result: NodeDownloadResult)] = [:]
    private var cancelled = false
    var progress: ((String) -> Void)?
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 300
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()
    private var mirror: String {
        let env = ProcessInfo.processInfo.environment
        return [env["NODEJS_ORG_MIRROR"], env["NVM_NODEJS_ORG_MIRROR"], cachedNodeMirrors["NODEJS_ORG_MIRROR"], cachedNodeMirrors["NVM_NODEJS_ORG_MIRROR"]].compactMap { $0 }.first(where: { !$0.isEmpty })?.trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? "https://nodejs.org/dist"
    }
    func cancel() {
        stateLock.lock(); cancelled = true; task?.cancel(); stateLock.unlock()
    }
    private func checkCancelled() throws {
        stateLock.lock(); let stopped = cancelled; stateLock.unlock()
        if stopped { throw DesktopError.message("下载已取消") }
    }
    private func request(_ url: URL, destination: URL? = nil, timeout: Double = 30) throws -> Data {
        try checkCancelled()
        let result = NodeDownloadResult()
        let next: URLSessionTask
        if let destination = destination {
            next = session.downloadTask(with: url)
            stateLock.lock(); downloads[next.taskIdentifier] = (destination, result); stateLock.unlock()
        } else {
            next = session.dataTask(with: url) { data, response, error in
                result.data = data ?? Data(); result.response = response; result.error = error; result.done.signal()
            }
        }
        stateLock.lock(); task = next; let stopped = cancelled; stateLock.unlock()
        defer { stateLock.lock(); downloads.removeValue(forKey: next.taskIdentifier); stateLock.unlock() }
        if stopped { next.cancel(); throw DesktopError.message("下载已取消") }
        next.resume()
        if result.done.wait(timeout: .now() + timeout) == .timedOut { next.cancel(); throw DesktopError.message("下载超时，请重试") }
        try checkCancelled()
        if let error = result.error { throw error }
        guard (result.response as? HTTPURLResponse)?.statusCode == 200 else {
            throw DesktopError.message("下载失败：HTTP \((result.response as? HTTPURLResponse)?.statusCode ?? 0)，请重试")
        }
        if url.lastPathComponent == "SHASUMS256.txt", result.response?.url?.scheme != "https" || result.response?.url?.host != "nodejs.org" {
            throw DesktopError.message("校验清单必须来自 nodejs.org")
        }
        return result.data
    }
    func latest() throws -> NodeRelease {
        defer { session.finishTasksAndInvalidate() }
        guard let url = URL(string: mirror + "/index.json") else { throw DesktopError.message("Node.js 镜像地址无效") }
        return try latestNodeLTS(request(url), arch: nodeArchitecture)
    }
    func install(_ release: NodeRelease) throws {
        defer { session.finishTasksAndInvalidate() }
        let fm = FileManager.default
        try fm.createDirectory(at: nodeRuntimeRoot, withIntermediateDirectories: true)
        let free = (try fm.attributesOfFileSystem(forPath: nodeRuntimeRoot.path)[.systemFreeSize] as? NSNumber)?.int64Value ?? 0
        guard free >= 200 * 1024 * 1024 else { throw DesktopError.message("磁盘剩余空间不足，至少需要 200MB") }
        let staging = nodeRuntimeRoot.appendingPathComponent(".staging-" + UUID().uuidString)
        try fm.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: staging) }
        let stem = "node-\(release.version)-darwin-\(nodeArchitecture)", filename = stem + ".tar.gz"
        let archive = staging.appendingPathComponent(filename), deadline = Date().addingTimeInterval(300)
        progress?("正在读取官方校验清单…")
        // The archive mirror is never trusted to supply its own checksum.
        guard let sumsURL = URL(string: "https://nodejs.org/dist/\(release.version)/SHASUMS256.txt") else { throw DesktopError.message("Node.js 校验地址无效") }
        let sums = try request(sumsURL)
        let expected = try nodeChecksum(String(decoding: sums, as: UTF8.self), filename: filename)
        progress?("正在下载 \(release.version)…")
        guard let url = URL(string: mirror + "/\(release.version)/" + filename) else { throw DesktopError.message("Node.js 镜像地址无效") }
        _ = try request(url, destination: archive, timeout: max(1, deadline.timeIntervalSinceNow))
        progress?("正在校验 SHA-256…")
        let file = try FileHandle(forReadingFrom: archive)
        defer { try? file.close() }
        var hash = SHA256()
        while let chunk = try file.read(upToCount: 1024 * 1024), !chunk.isEmpty { try checkCancelled(); hash.update(data: chunk) }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == expected else { throw DesktopError.message("Node.js SHA-256 校验失败，请重试") }
        let extracted = staging.appendingPathComponent("extracted")
        try fm.createDirectory(at: extracted, withIntermediateDirectories: false)
        progress?("正在安装并检查 Node.js…")
        _ = try run(URL(fileURLWithPath: "/usr/bin/tar"), ["--no-xattrs", "-xzf", archive.path, "-C", extracted.path, "--strip-components=1", stem + "/bin/node"], environment: ProcessInfo.processInfo.environment, timeout: 30)
        let version = try run(extracted.appendingPathComponent("bin/node"), ["-p", "process.versions.node"], environment: ProcessInfo.processInfo.environment, timeout: 10)
        guard supportedNode(version), "v" + version == release.version else { throw DesktopError.message("下载的 Node.js 无法运行或版本不匹配") }
        try checkCancelled()
        let installed = nodeRuntimeRoot.appendingPathComponent(release.version + "-" + UUID().uuidString)
        let link = nodeRuntimeRoot.appendingPathComponent(".current-" + UUID().uuidString)
        var switched = false
        defer { try? fm.removeItem(at: link); if !switched { try? fm.removeItem(at: installed) } }
        try fm.moveItem(at: extracted, to: installed)
        try fm.createSymbolicLink(atPath: link.path, withDestinationPath: installed.lastPathComponent)
        try checkCancelled()
        guard Darwin.rename(link.path, nodeRuntimeRoot.appendingPathComponent("current").path) == 0 else { throw DesktopError.message("无法切换托管 Node.js：\(String(cString: strerror(errno)))") }
        switched = true
        removeOldNodeRuntimes(nodeRuntimeRoot)
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        stateLock.lock(); let tracked = downloads[downloadTask.taskIdentifier] != nil; stateLock.unlock()
        guard tracked else { return }
        let mb = Double(totalBytesWritten) / (1024 * 1024)
        progress?(totalBytesExpectedToWrite > 0 ? String(format: "正在下载 Node.js… %.0f%%（%.1fMB）", Double(totalBytesWritten) * 100 / Double(totalBytesExpectedToWrite), mb) : String(format: "正在下载 Node.js… %.1fMB", mb))
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        stateLock.lock(); let download = downloads[downloadTask.taskIdentifier]; stateLock.unlock()
        guard let download = download else { return }
        do { try FileManager.default.moveItem(at: location, to: download.destination) }
        catch { download.result.error = error }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        stateLock.lock(); let download = downloads.removeValue(forKey: task.taskIdentifier); stateLock.unlock()
        guard let download = download else { return }
        download.result.response = task.response
        if download.result.error == nil { download.result.error = error }
        download.result.done.signal()
    }
}

private func makeMenuBarIcon() -> NSImage {
    let px = 36
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    rep.size = NSSize(width: 18, height: 18)
    NSGraphicsContext.saveGraphicsState()
    if let nsCtx = NSGraphicsContext(bitmapImageRep: rep) {
        NSGraphicsContext.current = nsCtx
        let cg = nsCtx.cgContext
        cg.setAllowsAntialiasing(true)
        cg.setShouldAntialias(true)
        cg.scaleBy(x: 0.5, y: 0.5) // draw in crisp 36x36 coordinate space
        cg.setStrokeColor(NSColor.black.cgColor)
        cg.setFillColor(NSColor.black.cgColor)
        cg.setLineCap(.round)
        cg.setLineJoin(.round)

        // Left CLI chevron `>`
        cg.setLineWidth(4.0)
        cg.move(to: CGPoint(x: 4.5, y: 27.5))
        cg.addLine(to: CGPoint(x: 14.2, y: 18.0))
        cg.addLine(to: CGPoint(x: 4.5, y: 8.5))
        cg.strokePath()

        // 3 routing curves fanning to 3 agent nodes
        cg.setLineWidth(2.6)
        let apex = CGPoint(x: 14.5, y: 18.0)
        let targets = [CGPoint(x: 28.0, y: 27.5), CGPoint(x: 29.0, y: 18.0), CGPoint(x: 28.0, y: 8.5)]
        for pt in targets {
            cg.move(to: apex)
            cg.addCurve(to: pt, control1: CGPoint(x: 20.0, y: 18.0), control2: CGPoint(x: 21.0, y: pt.y))
            cg.strokePath()
            cg.fillEllipse(in: CGRect(x: pt.x - 3.1, y: pt.y - 3.1, width: 6.2, height: 6.2))
        }
    }
    NSGraphicsContext.restoreGraphicsState()
    let img = NSImage(size: NSSize(width: 18, height: 18))
    img.addRepresentation(rep)
    img.isTemplate = true
    img.accessibilityDescription = "Clef"
    return img
}

private func hotKeyCallback(_ next: EventHandlerCallRef?, _ event: EventRef?, _ userData: UnsafeMutableRawPointer?) -> OSStatus {
    guard let userData = userData else { return OSStatus(eventNotHandledErr) }
    let app = Unmanaged<AppDelegate>.fromOpaque(userData).takeUnretainedValue()
    DispatchQueue.main.async { app.toggleWindow() }
    return noErr
}

private func attachmentFileURLs(_ pasteboard: NSPasteboard) -> [URL] {
    pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
}

private final class AttachmentWebView: WKWebView {
    var droppedAttachmentURLs: [URL] = []
    var pickedAttachmentURLs: [URL] = []

    private func fileDrag(_ sender: NSDraggingInfo) -> Bool {
        trustedURL(url) && sender.draggingPasteboard.availableType(from: [.fileURL]) != nil
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        let operation = super.draggingEntered(sender)
        return operation.isEmpty && fileDrag(sender) ? .copy : operation
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        let operation = super.draggingUpdated(sender)
        return operation.isEmpty && fileDrag(sender) ? .copy : operation
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        super.prepareForDragOperation(sender) || fileDrag(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        droppedAttachmentURLs = fileDrag(sender) ? attachmentFileURLs(sender.draggingPasteboard) : []
        if super.performDragOperation(sender) { return true }
        guard !droppedAttachmentURLs.isEmpty else { return false }
        let point = convert(sender.draggingLocation, from: nil)
        callAsyncJavaScript("window.ClefAttachments?.nativeDrop(x, y)", arguments: [
            "x": point.x, "y": isFlipped ? point.y : bounds.height - point.y,
        ], in: nil, in: .page, completionHandler: nil)
        return true
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    private var window: NSWindow!
    private var webView: AttachmentWebView!
    private var statusItem: NSStatusItem!
    private var runtime: NodeRuntime?
    private var serviceStarting = false
    private var startupVisible = true
    private var startupGeneration = UUID()
    private var runtimeRelease: NodeRelease?
    private var runtimeInstaller: NodeInstaller?
    private var runtimeProgressUpdate: DispatchWorkItem?
    private var pendingRuntimeStatus = ""
    private var pageReady = false
    private var pendingSelection: String?
    private var pendingPairing: String?
    private var pendingNewSession = false
    private var pendingOpenUpdates = false
    private var hotKey: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private var launchItem: NSMenuItem?
    private var runningCount = 0
    private var waitingCount = 0

    func applicationDidFinishLaunching(_ notification: Notification) {
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        if let existing = others.first {
            DistributedNotificationCenter.default().postNotificationName(activationName, object: nil, userInfo: pendingSelection.map { ["sessionId": $0] }, deliverImmediately: true)
            existing.activate(options: [.activateAllWindows])
            NSApp.terminate(nil)
            return
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(activateFromAnotherInstance(_:)), name: activationName, object: nil)
        buildMenu()
        buildWindow()
        buildStatusItem()
        registerHotKey()
        UNUserNotificationCenter.current().delegate = self
        showWindow()
        startService(restart: false)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let id = urls.compactMap(deepLinkSessionID).last else { return }
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        if let existing = others.first {
            DistributedNotificationCenter.default().postNotificationName(activationName, object: nil, userInfo: ["sessionId": id], deliverImmediately: true)
            existing.activate(options: [.activateAllWindows])
            NSApp.terminate(nil)
            return
        }
        // macOS may deliver URLs before applicationDidFinishLaunching creates the window.
        selectSession(id)
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let hotKey = hotKey { UnregisterEventHotKey(hotKey) }
        if let hotKeyHandler = hotKeyHandler { RemoveEventHandler(hotKeyHandler) }
        DistributedNotificationCenter.default().removeObserver(self)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { showWindow(); return true }
    func windowShouldClose(_ sender: NSWindow) -> Bool { sender.orderOut(nil); return false }

    private func item(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
        let result = NSMenuItem(title: title, action: action, keyEquivalent: key)
        result.target = self
        return result
    }

    private func buildMenu() {
        let menu = NSMenu()
        let app = NSMenuItem(title: "Clef", action: nil, keyEquivalent: "")
        app.submenu = NSMenu(title: "Clef")
        app.submenu?.addItem(item("新建会话", #selector(newSession), "n"))
        app.submenu?.addItem(item("检查更新…", #selector(checkUpdates)))
        app.submenu?.addItem(.separator())
        app.submenu?.addItem(item("退出 Clef", #selector(quit), "q"))
        menu.addItem(app)
        let edit = NSMenuItem(title: "编辑", action: nil, keyEquivalent: "")
        edit.submenu = NSMenu(title: "编辑")
        let commands = [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")]
        for (title, selector, key) in commands {
            let command = NSMenuItem(title: title, action: Selector(selector), keyEquivalent: key)
            command.target = nil
            if key == "Z" { command.keyEquivalent = "z"; command.keyEquivalentModifierMask = [.command, .shift] }
            edit.submenu?.addItem(command)
        }
        menu.addItem(edit)
        let view = NSMenuItem(title: "显示", action: nil, keyEquivalent: "")
        view.submenu = NSMenu(title: "显示")
        view.submenu?.addItem(item("切换侧边栏", #selector(toggleSidebar), "b"))
        view.submenu?.addItem(item("命令面板", #selector(composerShortcut(_:)), "k"))
        view.submenu?.addItem(item("快捷键一览", #selector(composerShortcut(_:)), "/"))
        view.submenu?.addItem(item("重新加载", #selector(reload), "r"))
        view.submenu?.addItem(item("显示主窗口", #selector(showWindow)))
        menu.addItem(view)
        NSApp.mainMenu = menu
    }

    private func buildWindow() {
        let controller = WKUserContentController()
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "agentBridge")
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        webView = AttachmentWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Clef"
        window.minSize = NSSize(width: 660, height: 480)
        window.contentView = webView
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        let splash = """
        <html><body style='margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:14px -apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;background:#f8fafc'>
        <div style='width:54px;height:54px;border-radius:14px;background:linear-gradient(135deg,#171c40,#090b1a);display:flex;align-items:center;justify-content:center;box-shadow:0 8px 24px rgba(15,23,42,0.18)'>
          <svg width='30' height='30' viewBox='0 0 36 36' fill='none'>
            <path d='M6 9.5L15 18L6 26.5' stroke='#fff' stroke-width='3.6' stroke-linecap='round' stroke-linejoin='round'/>
            <path d='M15.2 18C20 18 21 10.5 27 10.5' stroke='#38bdf8' stroke-width='2.4' stroke-linecap='round'/>
            <path d='M15.2 18H28' stroke='#e2e8f0' stroke-width='2.4' stroke-linecap='round'/>
            <path d='M15.2 18C20 18 21 25.5 27 25.5' stroke='#818cf8' stroke-width='2.4' stroke-linecap='round'/>
            <circle cx='28.5' cy='10.5' r='2.8' fill='#38bdf8'/>
            <circle cx='29.5' cy='18' r='2.8' fill='#fff'/>
            <circle cx='28.5' cy='25.5' r='2.8' fill='#818cf8'/>
          </svg>
        </div>
        <div>正在启动 Clef…</div>
        </body></html>
        """
        webView.loadHTMLString(splash, baseURL: nil)
    }

    private func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.image = makeMenuBarIcon()
            button.target = self
            button.action = #selector(statusClick)
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
            button.toolTip = "Clef · Ctrl + Option + A"
        }
    }

    @objc private func statusClick() {
        guard let button = statusItem.button else { return }
        if NSApp.currentEvent?.type == .rightMouseUp {
            let menu = NSMenu()
            menu.addItem(item("显示主窗口", #selector(showWindow)))
            menu.addItem(item("新建会话", #selector(newSession)))
            menu.addItem(.separator())
            menu.addItem(item("重启监听服务", #selector(restartService)))
            menu.addItem(item("检查更新…", #selector(checkUpdates)))
            let login = item("开机自启", #selector(toggleLogin))
            login.state = SMAppService.mainApp.status == .enabled ? .on : .off
            launchItem = login
            menu.addItem(login)
            menu.addItem(.separator())
            menu.addItem(item("退出 Clef", #selector(quit)))
            menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.minY), in: button)
        } else { toggleWindow() }
    }

    private func registerHotKey() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), hotKeyCallback, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), &hotKeyHandler)
        let id = EventHotKeyID(signature: OSType(0x41425247), id: 1)
        RegisterEventHotKey(UInt32(kVK_ANSI_A), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &hotKey)
    }

    @objc private func activateFromAnotherInstance(_ notification: Notification) {
        if let id = notification.userInfo?["sessionId"] as? String, matches(id, "^[0-9a-fA-F-]{8,64}$") { selectSession(id) }
        else if window != nil { showWindow() }
    }
    @objc func showWindow() { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil) }
    func toggleWindow() { if window.isVisible && NSApp.isActive { window.orderOut(nil) } else { showWindow() } }
    @objc private func quit() { NSApp.terminate(nil) }
    @objc private func reload() { webView.reload() }
    @objc private func toggleSidebar() {
        showWindow()
        if pageReady { webView.evaluateJavaScript("window.__clefToggleSidebar?.()", completionHandler: nil) }
    }
    @objc private func composerShortcut(_ sender: NSMenuItem) {
        showWindow()
        if pageReady {
            webView.callAsyncJavaScript("window.__clefComposerShortcut?.(key)", arguments: ["key": sender.keyEquivalent], in: nil, in: .page, completionHandler: nil)
        }
    }
    @objc private func checkUpdates() {
        showWindow()
        if pageReady { webView.evaluateJavaScript("window.__clefOpenUpdates?.()", completionHandler: nil) }
        else { pendingOpenUpdates = true }
    }
    @objc private func newSession() {
        showWindow()
        if pageReady { webView.evaluateJavaScript("window.__agentBridgeNewSession?.()", completionHandler: nil) }
        else { pendingNewSession = true }
    }
    @objc private func restartService() { startService(restart: true) }
    @objc private func toggleLogin() {
        do { try setLogin(SMAppService.mainApp.status != .enabled) }
        catch { showError(error.localizedDescription) }
    }

    private func setLogin(_ enabled: Bool) throws {
        if enabled { try SMAppService.mainApp.register() }
        else { try SMAppService.mainApp.unregister() }
        launchItem?.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    private func loginState() -> [String: Any] {
        let status = SMAppService.mainApp.status
        return ["enabled": status == .enabled, "requiresApproval": status == .requiresApproval]
    }

    private func startService(restart: Bool) {
        guard !serviceStarting, runtimeInstaller == nil else { return }
        serviceStarting = true
        startupGeneration = UUID()
        DispatchQueue.global(qos: .userInitiated).async {
            var selected: NodeRuntime?
            do {
                let fm = FileManager.default
                for name in (try? fm.contentsOfDirectory(atPath: nodeRuntimeRoot.path)) ?? [] where name.hasPrefix(".staging-") {
                    try? fm.removeItem(at: nodeRuntimeRoot.appendingPathComponent(name))
                }
                let runtime = try selectNode()
                selected = runtime
                let launcher = projectRoot.appendingPathComponent("monitor/launch.mjs")
                guard FileManager.default.fileExists(atPath: launcher.path) else { throw DesktopError.message("找不到 \(launcher.path)") }
                let launchStarted = ProcessInfo.processInfo.systemUptime
                defer { logStartupTiming("desktop.launch", since: launchStarted, ["node": runtime.url.path, "restart": restart]) }
                _ = try run(runtime.url, [launcher.path] + (restart ? ["--restart"] : []), environment: runtime.environment, timeout: 30)
                DispatchQueue.main.async {
                    self.runtime = runtime
                    self.serviceStarting = false
                    self.startupVisible = false
                    self.pageReady = false
                    if restart && trustedURL(self.webView.url) { self.webView.reload() }
                    else { self.webView.load(URLRequest(url: serviceURL)) }
                }
            } catch {
                let hasNode = selected != nil
                DispatchQueue.main.async {
                    self.serviceStarting = false
                    if hasNode { self.showStartupPage("启动失败：\(error.localizedDescription)\n请检查端口 43917 是否被占用。") }
                    else { self.showRuntimeSetup(error.localizedDescription) }
                }
            }
        }
    }

    private func showStartupPage(_ message: String, download: Bool = false, busy: Bool = false) {
        runtimeProgressUpdate?.cancel(); runtimeProgressUpdate = nil
        startupVisible = true
        let escaped = message.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        let controls = busy ? "<button onclick=\"location.href='clef-startup://cancel'\">取消下载</button>" :
            (download ? "<button onclick=\"location.href='clef-startup://download'\">下载 Node.js</button> " : "") + "<button onclick=\"location.href='clef-startup://retry'\">重试</button>"
        webView.loadHTMLString("""
        <!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
        <style>body{font:15px -apple-system,sans-serif;margin:0;display:grid;place-content:center;height:100vh;padding:0 40px;box-sizing:border-box;line-height:1.7}p{white-space:pre-line}button{font:inherit;padding:7px 18px;margin-right:8px;cursor:pointer}a{color:#4688ee}</style>
        <h2>Clef</h2><p id="status">\(escaped)</p><div>\(controls)</div>
        <p>也可使用 <a href="https://nodejs.org/en/download">Node.js 官网安装包</a>，或在终端运行 <code>brew install node</code> 后重试。</p>
        """, baseURL: nil)
    }

    private func showRuntimeSetup(_ reason: String) {
        if let release = runtimeRelease {
            showStartupPage("\(reason)\n可下载 Node.js \(release.version) LTS（压缩包约 50MB，安装约 110MB）。", download: true)
            return
        }
        showStartupPage("\(reason)\n正在读取最新 LTS 版本…")
        let generation = startupGeneration
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let release = try NodeInstaller().latest()
                DispatchQueue.main.async {
                    guard generation == self.startupGeneration else { return }
                    self.runtimeRelease = release
                    self.showRuntimeSetup(reason)
                }
            } catch {
                DispatchQueue.main.async {
                    guard generation == self.startupGeneration else { return }
                    self.showStartupPage("\(reason)\n无法读取下载信息：\(error.localizedDescription)")
                }
            }
        }
    }

    private func updateStartupStatus(_ message: String, installer: NodeInstaller) {
        pendingRuntimeStatus = message
        guard runtimeProgressUpdate == nil else { return }
        let update = DispatchWorkItem { [weak self, weak installer] in
            guard let app = self else { return }
            app.runtimeProgressUpdate = nil
            guard let installer = installer, app.runtimeInstaller === installer,
                  app.startupVisible, app.webView.url?.absoluteString == "about:blank",
                  let data = try? JSONSerialization.data(withJSONObject: app.pendingRuntimeStatus, options: [.fragmentsAllowed]),
                  let value = String(data: data, encoding: .utf8) else { return }
            app.webView.evaluateJavaScript("(() => { const status = document.getElementById('status'); if (status) status.textContent = \(value); })()", completionHandler: nil)
        }
        runtimeProgressUpdate = update
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: update)
    }

    private func downloadNode() {
        guard let release = runtimeRelease, runtimeInstaller == nil, !serviceStarting else { return }
        let installer = NodeInstaller()
        runtimeInstaller = installer
        installer.progress = { [weak self, weak installer] message in DispatchQueue.main.async { if let app = self, let installer = installer, app.runtimeInstaller === installer { app.updateStartupStatus(message, installer: installer) } } }
        showStartupPage("准备下载 Node.js \(release.version)…", busy: true)
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try installer.install(release)
                DispatchQueue.main.async { self.runtimeInstaller = nil; self.startService(restart: false) }
            } catch {
                DispatchQueue.main.async { self.runtimeInstaller = nil; self.showRuntimeSetup(error.localizedDescription) }
            }
        }
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Clef"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        if window.attachedSheet == nil { alert.beginSheetModal(for: window, completionHandler: nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if startupVisible, webView.url?.absoluteString == "about:blank", navigationAction.sourceFrame.isMainFrame, let url = navigationAction.request.url, url.scheme == "clef-startup" {
            decisionHandler(.cancel)
            switch url.host {
            case "download": downloadNode()
            case "retry": startService(restart: false)
            case "cancel": runtimeInstaller?.cancel()
            default: break
            }
            return
        }
        if trustedURL(navigationAction.request.url) { decisionHandler(.allow) }
        else { openExternal(navigationAction.request.url); decisionHandler(.cancel) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil {
            if trustedURL(navigationAction.request.url), let url = navigationAction.request.url { webView.load(URLRequest(url: url)) }
            else { openExternal(navigationAction.request.url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, trustedURL(frame.request.url) else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            let urls = response == .OK ? panel.urls : nil
            self.webView.pickedAttachmentURLs = urls ?? []
            completionHandler(urls)
        }
    }

    private func attachmentGrant(_ url: URL, temporary: Bool = false) throws -> [String: Any] {
        let fm = FileManager.default
        let directory = dataRoot.appendingPathComponent("state/attachments/.desktop", isDirectory: true)
        try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let source = url.resolvingSymlinksInPath()
        let info = try source.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentTypeKey])
        let isDirectory = info.isDirectory == true
        let id = UUID().uuidString.lowercased()
        let name = temporary ? "粘贴图片.png" : url.lastPathComponent
        let mimeType = isDirectory ? "application/x-clef-folder" : info.contentType?.preferredMIMEType ?? "application/octet-stream"
        let grant = try JSONSerialization.data(withJSONObject: ["name": name, "path": source.path, "mimeType": mimeType, "temporary": temporary])
        guard fm.createFile(atPath: directory.appendingPathComponent(id).path, contents: grant, attributes: [.posixPermissions: 0o600]) else {
            throw DesktopError.message("无法转交附件")
        }
        var result: [String: Any] = ["desktop": id, "name": name, "mimeType": mimeType]
        if !isDirectory { result["size"] = info.fileSize }
        return result
    }

    private func pastedAttachmentGrants() throws -> [[String: Any]] {
        let pasteboard = NSPasteboard.general
        let urls = attachmentFileURLs(pasteboard)
        if !urls.isEmpty { return try urls.map { try attachmentGrant($0) } }
        let png = pasteboard.data(forType: .png) ?? pasteboard.data(forType: .tiff)
            .flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }
        guard let png else { return [] }
        let directory = dataRoot.appendingPathComponent("state/attachments/.desktop", isDirectory: true)
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let url = directory.appendingPathComponent(UUID().uuidString + ".png")
        guard fm.createFile(atPath: url.path, contents: png, attributes: [.posixPermissions: 0o600]) else {
            throw DesktopError.message("无法转交粘贴图片")
        }
        return [try attachmentGrant(url, temporary: true)]
    }

    // Without these, WKWebView silently returns false from confirm() and drops alert().
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Clef"
        alert.informativeText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Clef"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    private var pageLoadStarted: TimeInterval?
    private var showingNavigationError = false
    private func showNavigationError(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled, !showingNavigationError else { return }
        pageReady = false
        showingNavigationError = true
        let message = error.localizedDescription
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        webView.loadHTMLString("""
        <!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
        <style>body{font:15px -apple-system,sans-serif;padding:48px;line-height:1.6}a{color:#4688ee}</style>
        <h2>无法加载 Clef</h2><p>\(message)</p><a href="\(serviceURL.absoluteString)">重试连接</a>
        """, baseURL: serviceURL)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showNavigationError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showNavigationError(error)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        pageReady = false
        if ProcessInfo.processInfo.environment["CLEF_STARTUP_TIMING"] == "1" { pageLoadStarted = ProcessInfo.processInfo.systemUptime }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard trustedURL(webView.url) else { return }
        if showingNavigationError { showingNavigationError = false; return }
        guard webView.url?.absoluteString != "about:blank" else { return }
        if let started = pageLoadStarted { logStartupTiming("desktop.firstScreen", since: started); pageLoadStarted = nil }
        pageReady = true
        if let id = pendingSelection { pendingSelection = nil; selectSession(id) }
        if pendingNewSession { pendingNewSession = false; newSession() }
        if pendingOpenUpdates { pendingOpenUpdates = false; checkUpdates() }
        if let id = pendingPairing { pendingPairing = nil; openPairing(id) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", ["127.0.0.1", "localhost"].contains(origin.host), origin.port == 43917 else {
            replyHandler(nil, "拒绝非本地监听页的桌面调用"); return
        }
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { replyHandler(nil, "无效的桌面调用"); return }
        let fields: [String: Set<String>] = [
            "getWindowState": ["action"], "pickDirectory": ["action"], "pickExportPath": ["action", "filename"], "getLaunchAtLogin": ["action"], "setLaunchAtLogin": ["action", "enabled"],
            "updateBadge": ["action", "running", "waitingHigh"], "notify": ["action", "sessionId", "title", "body"],
            "notifyPairing": ["action", "requestId", "deviceName"],
            "droppedAttachments": ["action"], "pickedAttachments": ["action"], "pastedAttachments": ["action"],
            "openTerminal": ["action", "sessionId"], "launchCliAuth": ["action", "provider"], "revealInFinder": ["action", "path"], "openWithPreview": ["action", "path"]
        ]
        guard let allowed = fields[action], Set(body.keys).isSubset(of: allowed) else { replyHandler(nil, "未知操作或包含不允许的字段"); return }
        switch action {
        case "getWindowState": replyHandler(["foreground": NSApp.isActive && window.isKeyWindow], nil)
        case "pickDirectory":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.prompt = "选择工作目录"
            panel.beginSheetModal(for: window) { response in replyHandler(response == .OK ? panel.url?.path : nil, nil) }
        case "droppedAttachments", "pickedAttachments", "pastedAttachments":
            do {
                if action == "pastedAttachments" { replyHandler(try pastedAttachmentGrants(), nil) }
                else {
                    let urls: [URL]
                    if action == "droppedAttachments" {
                        urls = webView.droppedAttachmentURLs
                        webView.droppedAttachmentURLs = []
                    } else {
                        urls = webView.pickedAttachmentURLs
                        webView.pickedAttachmentURLs = []
                    }
                    replyHandler(try urls.map { try attachmentGrant($0) }, nil)
                }
            } catch { replyHandler(nil, error.localizedDescription) }
        case "pickExportPath":
            guard let filename = body["filename"] as? String, !filename.isEmpty, !filename.contains("/"), !filename.utf8.contains(0) else { replyHandler(nil, "无效的文件名"); return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = filename
            panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            panel.canCreateDirectories = true
            panel.prompt = "保存"
            if let type = UTType(filenameExtension: (filename as NSString).pathExtension) { panel.allowedContentTypes = [type] }
            panel.beginSheetModal(for: window) { response in replyHandler(response == .OK ? panel.url?.path : nil, nil) }
        case "getLaunchAtLogin": replyHandler(loginState(), nil)
        case "setLaunchAtLogin":
            guard let enabled = body["enabled"] as? Bool else { replyHandler(nil, "enabled 必须是布尔值"); return }
            do { try setLogin(enabled); replyHandler(loginState(), nil) } catch { replyHandler(nil, error.localizedDescription) }
        case "updateBadge":
            runningCount = max(0, min(9999, (body["running"] as? Int) ?? 0))
            waitingCount = max(0, min(9999, (body["waitingHigh"] as? Int) ?? 0))
            statusItem.button?.title = (runningCount > 0 ? " \(runningCount)" : "") + (waitingCount > 0 ? " · !\(waitingCount)" : "")
            statusItem.button?.toolTip = "Clef · 运行 \(runningCount) · 高风险待确认 \(waitingCount)"
            NSApp.dockTile.badgeLabel = waitingCount > 0 ? "!\(waitingCount)" : runningCount > 0 ? String(runningCount) : nil
            replyHandler(true, nil)
        case "notify", "notifyPairing":
            let content = UNMutableNotificationContent()
            if action == "notifyPairing" {
                guard let id = body["requestId"] as? String, let name = body["deviceName"] as? String else { replyHandler(nil, "无效的配对请求"); return }
                content.title = "手机配对请求"
                content.body = "\(name) 请求配对。点按查看核对数字。"
                content.userInfo = ["requestId": id]
            } else {
                guard let id = body["sessionId"] as? String, matches(id, "^[0-9a-fA-F-]{8,64}$") else { replyHandler(nil, "无效的会话 ID"); return }
                content.title = String((body["title"] as? String ?? "Clef").prefix(120))
                content.body = String((body["body"] as? String ?? "").prefix(500))
                content.userInfo = ["sessionId": id]
            }
            guard !(NSApp.isActive && window.isKeyWindow) else { replyHandler(false, nil); return }
            content.sound = .default
            let center = UNUserNotificationCenter.current()
            let deliver = {
                center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
                    DispatchQueue.main.async { replyHandler(error == nil, error?.localizedDescription) }
                }
            }
            center.getNotificationSettings { settings in
                if settings.authorizationStatus == .notDetermined {
                    center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
                        if granted { deliver() } else { DispatchQueue.main.async { replyHandler(false, error?.localizedDescription) } }
                    }
                } else if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional { deliver() }
                else { DispatchQueue.main.async { replyHandler(false, nil) } }
            }
        case "openTerminal":
            guard let id = body["sessionId"] as? String, matches(id, "^[0-9a-fA-F-]{8,64}$") else { replyHandler(nil, "仅接受有效的 sessionId"); return }
            openTerminal(sessionId: id, reply: replyHandler)
        case "launchCliAuth":
            guard let provider = body["provider"] as? String else { replyHandler(nil, "provider 必须是字符串"); return }
            launchCliAuth(provider: provider, reply: replyHandler)
        case "revealInFinder", "openWithPreview":
            do {
                let path = try existingPath(body["path"])
                if action == "revealInFinder" { NSWorkspace.shared.activateFileViewerSelecting([path]); replyHandler(true, nil) }
                else {
                    let formats = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "tiff", "tif", "heic", "pdf"]
                    guard formats.contains(path.pathExtension.lowercased()), let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Preview") else { throw DesktopError.message("系统预览仅支持本地图片或 PDF 文件") }
                    NSWorkspace.shared.open([path], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                        DispatchQueue.main.async { replyHandler(error == nil, error?.localizedDescription) }
                    }
                }
            } catch { replyHandler(nil, error.localizedDescription) }
        default: replyHandler(nil, "未知桌面操作")
        }
    }

    private func existingPath(_ raw: Any?) throws -> URL {
        guard let path = raw as? String, path.hasPrefix("/"), !path.utf8.contains(0) else { throw DesktopError.message("需要本地绝对路径") }
        let url = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath()
        guard FileManager.default.fileExists(atPath: url.path) else { throw DesktopError.message("文件或目录不存在") }
        return url
    }

    private func fetchTerminalCommand(_ body: [String: String], timeout: TimeInterval, reply: @escaping (Any?, String?) -> Void, completion: @escaping (String, String) -> Void) {
        webView.evaluateJavaScript("document.querySelector('meta[name=\"bridge-token\"]')?.content") { value, error in
            if let error = error { reply(nil, error.localizedDescription); return }
            guard let token = value as? String else { reply(nil, "无法读取监听页鉴权令牌，请刷新页面后重试"); return }
            do {
                var request = URLRequest(url: serviceURL.appendingPathComponent("api/terminal-command"))
                request.httpMethod = "POST"
                request.timeoutInterval = timeout
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.setValue(token, forHTTPHeaderField: "X-Bridge-Token")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                URLSession.shared.dataTask(with: request) { data, response, error in
                    do {
                        if let error = error { throw error }
                        guard let data = data,
                              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw DesktopError.message("无法读取终端命令") }
                        guard (response as? HTTPURLResponse)?.statusCode == 200,
                              let title = root["title"] as? String,
                              let command = root["command"] as? String else { throw DesktopError.message(root["error"] as? String ?? "无法读取终端命令") }
                        completion(title, command)
                    } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
                }.resume()
            } catch { reply(nil, error.localizedDescription) }
        }
    }

    private func launchCliAuth(provider: String, reply: @escaping (Any?, String?) -> Void) {
        let openWithCommand: (String, String) -> Void = { title, command in
            do {
                let directory = FileManager.default.temporaryDirectory.appendingPathComponent("clef-auth-" + UUID().uuidString)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                let file = directory.appendingPathComponent("authorize.command")
                let path = self.runtime?.environment["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
                let banner = "echo \(shellQuote("=== Clef · \(title) ==="))\necho \(shellQuote("请按终端/浏览器提示完成授权，完成后返回 Clef 设置页点击刷新图标。"))"
                let script = "#!/bin/zsh -l\nexport PATH=\"$PATH:\"\(shellQuote(path))\n\(banner)\n\(command)\necho ''\necho \(shellQuote("授权流程已结束，可关闭此窗口并返回 Clef 点击刷新。"))\nexec \"${SHELL:-/bin/zsh}\" -l\n"
                try script.write(to: file, atomically: true, encoding: .utf8)
                try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
                DispatchQueue.main.async {
                    let workspace = NSWorkspace.shared
                    guard let app = workspace.urlForApplication(withBundleIdentifier: "com.googlecode.iterm2") ?? workspace.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else { reply(nil, "找不到 Terminal 或 iTerm2"); return }
                    workspace.open([file], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                        DispatchQueue.main.async { reply(error == nil, error?.localizedDescription) }
                    }
                }
            } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
        }

        fetchTerminalCommand(["action": "login", "provider": provider], timeout: 5, reply: reply, completion: openWithCommand)
    }

    private func openTerminal(sessionId: String, reply: @escaping (Any?, String?) -> Void) {
        fetchTerminalCommand(["action": "takeover", "sessionId": sessionId], timeout: 20, reply: reply) { _, command in
            do {
                let directory = FileManager.default.temporaryDirectory.appendingPathComponent("clef-takeover-" + UUID().uuidString)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                let file = directory.appendingPathComponent("takeover.command")
                let path = self.runtime?.environment["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
                let script = "#!/bin/zsh -l\nexport PATH=\"$PATH:\"\(shellQuote(path))\n\(command)\nexec \"${SHELL:-/bin/zsh}\" -l\n"
                try script.write(to: file, atomically: true, encoding: .utf8)
                try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
                DispatchQueue.main.async {
                    let workspace = NSWorkspace.shared
                    guard let app = workspace.urlForApplication(withBundleIdentifier: "com.googlecode.iterm2") ?? workspace.urlForApplication(withBundleIdentifier: "com.apple.Terminal") else { reply(nil, "找不到 Terminal 或 iTerm2"); return }
                    workspace.open([file], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                        DispatchQueue.main.async { reply(error == nil, error?.localizedDescription) }
                    }
                }
            } catch { DispatchQueue.main.async { reply(nil, error.localizedDescription) } }
        }
    }

    private func selectSession(_ id: String) {
        guard matches(id, "^[0-9a-fA-F-]{8,64}$") else { return }
        guard window != nil else { pendingSelection = id; return }
        showWindow()
        guard pageReady else { pendingSelection = id; return }
        guard let data = try? JSONSerialization.data(withJSONObject: id, options: [.fragmentsAllowed]), let encoded = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__agentBridgeSelect?.(\(encoded))", completionHandler: nil)
    }

    private func openPairing(_ id: String) {
        guard window != nil else { pendingPairing = id; return }
        showWindow()
        guard pageReady else { pendingPairing = id; return }
        webView.callAsyncJavaScript("window.__agentBridgePairing?.(requestId)", arguments: ["requestId": id], in: nil, in: .page, completionHandler: nil)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) { completionHandler([.banner, .sound]) }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        if let id = response.notification.request.content.userInfo["requestId"] as? String { DispatchQueue.main.async { self.openPairing(id) } }
        if let id = response.notification.request.content.userInfo["sessionId"] as? String { DispatchQueue.main.async { self.selectSession(id) } }
        completionHandler()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
