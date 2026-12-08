import AppKit
import WebKit
import UserNotifications
import ServiceManagement
import Carbon
import Darwin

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

private func run(_ executable: URL, _ arguments: [String], environment: [String: String], timeout: Double) throws -> String {
    let process = Process()
    let output = Pipe()
    let errors = Pipe()
    let done = DispatchSemaphore(value: 0)
    process.executableURL = executable
    process.arguments = arguments
    process.environment = environment
    process.currentDirectoryURL = projectRoot
    process.standardOutput = output
    process.standardError = errors
    process.terminationHandler = { _ in done.signal() }
    try process.run()
    if done.wait(timeout: .now() + timeout) == .timedOut {
        process.terminate()
        if done.wait(timeout: .now() + 2) == .timedOut { kill(process.processIdentifier, SIGKILL) }
        throw DesktopError.message("启动命令超时")
    }
    let text = String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    let errorText = String(data: errors.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    guard process.terminationStatus == 0 else { throw DesktopError.message(String(errorText.suffix(2000))) }
    return text.trimmingCharacters(in: .whitespacesAndNewlines)
}

private func selectNode() throws -> NodeRuntime {
    let started = ProcessInfo.processInfo.systemUptime
    defer { logStartupTiming("desktop.selectNode", since: started) }
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser
    let versions = home.appendingPathComponent(".nvm/versions/node")
    func versionParts(_ value: String) -> [Int] {
        value.replacingOccurrences(of: "v", with: "").split(separator: ".").prefix(3).map { Int($0) ?? 0 }
    }
    let names = ((try? fm.contentsOfDirectory(atPath: versions.path)) ?? []).sorted { a, b in
        let x = versionParts(a), y = versionParts(b)
        for i in 0..<min(x.count, y.count) { if x[i] != y[i] { return x[i] > y[i] } }
        return x.count > y.count
    }
    var candidates = names.map { versions.appendingPathComponent($0).appendingPathComponent("bin/node") }
    candidates += [URL(fileURLWithPath: "/opt/homebrew/bin/node"), URL(fileURLWithPath: "/usr/local/bin/node")]
    candidates += (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map { URL(fileURLWithPath: String($0)).appendingPathComponent("node") }
    for candidate in candidates where fm.isExecutableFile(atPath: candidate.path) {
        var env = ProcessInfo.processInfo.environment
        let required = [candidate.deletingLastPathComponent().path, "/opt/homebrew/bin", "/usr/local/bin", home.appendingPathComponent(".local/bin").path, "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        var paths: [String] = []
        for path in required + (env["PATH"] ?? "").split(separator: ":").map(String.init) where !paths.contains(path) { paths.append(path) }
        env["PATH"] = paths.joined(separator: ":")
        let probeStarted = ProcessInfo.processInfo.systemUptime
        let version = try? run(candidate, ["-p", "process.versions.node"], environment: env, timeout: 2)
        let numbers = version.map(versionParts) ?? []
        let supported = numbers.count >= 2 && (numbers[0] > 22 || (numbers[0] == 22 && numbers[1] >= 5))
        logStartupTiming("desktop.nodeProbe", since: probeStarted, ["candidate": candidate.path, "version": version ?? "", "supported": supported])
        if supported {
            return NodeRuntime(url: candidate, environment: env)
        }
    }
    throw DesktopError.message("未找到 Node.js 22.5 或更新版本。请安装后重新打开 Clef。")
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

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private var runtime: NodeRuntime?
    private var serviceStarting = false
    private var pageReady = false
    private var pendingSelection: String?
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
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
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
        webView = WKWebView(frame: .zero, configuration: configuration)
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
        guard !serviceStarting else { return }
        serviceStarting = true
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let runtime = try selectNode()
                let launcher = projectRoot.appendingPathComponent("monitor/launch.mjs")
                guard FileManager.default.fileExists(atPath: launcher.path) else { throw DesktopError.message("找不到 \(launcher.path)") }
                let launchStarted = ProcessInfo.processInfo.systemUptime
                defer { logStartupTiming("desktop.launch", since: launchStarted, ["node": runtime.url.path, "restart": restart]) }
                _ = try run(runtime.url, [launcher.path] + (restart ? ["--restart"] : []), environment: runtime.environment, timeout: 30)
                DispatchQueue.main.async {
                    self.runtime = runtime
                    self.serviceStarting = false
                    self.pageReady = false
                    if restart && trustedURL(self.webView.url) { self.webView.reload() }
                    else { self.webView.load(URLRequest(url: serviceURL)) }
                }
            } catch {
                DispatchQueue.main.async { self.serviceStarting = false; self.showError(error.localizedDescription) }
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
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", ["127.0.0.1", "localhost"].contains(origin.host), origin.port == 43917 else {
            replyHandler(nil, "拒绝非本地监听页的桌面调用"); return
        }
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { replyHandler(nil, "无效的桌面调用"); return }
        let fields: [String: Set<String>] = [
            "pickDirectory": ["action"], "getLaunchAtLogin": ["action"], "setLaunchAtLogin": ["action", "enabled"],
            "updateBadge": ["action", "running", "waitingHigh"], "notify": ["action", "sessionId", "title", "body"],
            "openTerminal": ["action", "sessionId"], "launchCliAuth": ["action", "provider"], "revealInFinder": ["action", "path"], "openWithPreview": ["action", "path"]
        ]
        guard let allowed = fields[action], Set(body.keys).isSubset(of: allowed) else { replyHandler(nil, "未知操作或包含不允许的字段"); return }
        switch action {
        case "pickDirectory":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.prompt = "选择工作目录"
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
        case "notify":
            guard let id = body["sessionId"] as? String, matches(id, "^[0-9a-fA-F-]{8,64}$") else { replyHandler(nil, "无效的会话 ID"); return }
            let content = UNMutableNotificationContent()
            content.title = String((body["title"] as? String ?? "Clef").prefix(120))
            content.body = String((body["body"] as? String ?? "").prefix(500))
            content.sound = .default
            content.userInfo = ["sessionId": id]
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
                DispatchQueue.main.async { replyHandler(error == nil, error?.localizedDescription) }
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
                let script = "#!/bin/zsh -l\nexport PATH=\(shellQuote(path))\n\(banner)\n\(command)\necho ''\necho \(shellQuote("授权流程已结束，可关闭此窗口并返回 Clef 点击刷新。"))\nexec \"${SHELL:-/bin/zsh}\" -l\n"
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
                let script = "#!/bin/zsh -l\nexport PATH=\(shellQuote(path))\n\(command)\nexec \"${SHELL:-/bin/zsh}\" -l\n"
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

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) { completionHandler([.banner, .sound]) }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        if let id = response.notification.request.content.userInfo["sessionId"] as? String { DispatchQueue.main.async { self.selectSession(id) } }
        completionHandler()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
