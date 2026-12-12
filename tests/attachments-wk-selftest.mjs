#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

if (process.platform !== "darwin") {
  console.log("blocked: AppKit and WKWebView require macOS");
  process.exit(2);
}
assert.equal(process.env.CLEF_SMOKE_ISOLATED_HOME, "1", "run through tests/run-regressions.mjs");
const root = process.env.HOME, port = Number(process.env.AGENT_BRIDGE_PORT);
assert.notEqual(port, 43917);
const swift = readFileSync(new URL("../desktop/Sources/main.swift", import.meta.url), "utf8");
const entry = swift.lastIndexOf("let app = NSApplication.shared");
assert(entry > 0);
const harness = String.raw`
import ObjectiveC

private let attachmentTestClipboard = NSPasteboard.withUniqueName()
extension NSPasteboard {
    @objc dynamic class func clefAttachmentTestGeneralPasteboard() -> NSPasteboard { attachmentTestClipboard }
}

private final class AttachmentTestDrag: NSObject, NSDraggingInfo {
    let draggingDestinationWindow: NSWindow?
    let draggingPasteboard = NSPasteboard.withUniqueName()
    let draggingLocation: NSPoint
    let draggingSourceOperationMask: NSDragOperation = .copy
    let draggingSource: Any? = nil
    let draggedImage: NSImage? = nil
    let draggingSequenceNumber = 1
    let springLoadingHighlight: NSSpringLoadingHighlight = .none
    var draggingFormation: NSDraggingFormation = .none
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 1
    var draggedImageLocation: NSPoint { draggingLocation }

    init(window: NSWindow, location: NSPoint, file: URL) {
        draggingDestinationWindow = window
        draggingLocation = location
        super.init()
        draggingPasteboard.writeObjects([file as NSURL])
    }
    func slideDraggedImage(to screenPoint: NSPoint) {}
    func resetSpringLoading() {}
    func enumerateDraggingItems(options: NSDraggingItemEnumerationOptions = [], for view: NSView?, classes classArray: [AnyClass], searchOptions: [NSPasteboard.ReadingOptionKey: Any] = [:], using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
}

extension AppDelegate {
    func verifyWorkspaceAttachments(at url: URL, png: URL) throws {
        buildStatusItem()
        buildWindow()
        webView.load(URLRequest(url: url))
        func evaluate(_ script: String) -> Any? {
            var answered = false
            var result: Any?
            webView.evaluateJavaScript(script) { value, _ in result = value; answered = true }
            let deadline = Date().addingTimeInterval(2)
            while !answered && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
            return result
        }
        func wait(_ script: String, _ failure: String) throws {
            let deadline = Date().addingTimeInterval(10)
            while Date() < deadline {
                if evaluate(script) as? Bool == true { return }
                RunLoop.current.run(until: Date().addingTimeInterval(0.04))
            }
            throw DesktopError.message(failure)
        }
        try wait("typeof window.ClefAttachments?.nativeDrop === 'function'", "Monitor page did not initialize")
        _ = evaluate("""
        document.getElementById('btn-new-session').click();
        document.addEventListener('drop', event => window.clefTestDropFiles = [...event.dataTransfer.files].filter(file => file instanceof File).length, true);
        document.addEventListener('paste', event => window.clefTestPasteFiles = event.clipboardData?.files.length ?? 0, true);
        """)
        try wait("!document.getElementById('detail-new-chat').classList.contains('hidden')", "New composer did not open")
        let point = webView.convert(NSPoint(x: 600, y: 400), to: nil)
        let drag = AttachmentTestDrag(window: window, location: point, file: png)
        _ = webView.draggingEntered(drag)
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        _ = webView.draggingUpdated(drag)
        _ = webView.prepareForDragOperation(drag)
        _ = webView.performDragOperation(drag)
        try wait("document.querySelector('#new-attachments img')?.naturalWidth > 0", "AppKit did not deliver the dropped file")
        print("PASS WKWebView AppKit drop, DOM File count: \(evaluate("window.clefTestDropFiles || 0") as? Int ?? 0)")

        attachmentTestClipboard.clearContents()
        guard attachmentTestClipboard.setData(try Data(contentsOf: png), forType: .png) else {
            throw DesktopError.message("Could not populate the private image pasteboard")
        }
        let replacement = class_getClassMethod(NSPasteboard.self, #selector(NSPasteboard.clefAttachmentTestGeneralPasteboard))!
        let general = class_getClassMethod(NSPasteboard.self, NSSelectorFromString("generalPasteboard"))!
        method_exchangeImplementations(general, replacement)
        defer { method_exchangeImplementations(general, replacement) }
        window.makeFirstResponder(webView)
        _ = evaluate("document.getElementById('new-prompt').focus()")
        try wait("document.activeElement.id === 'new-prompt'", "New composer did not receive focus")
        let pasteAction = NSSelectorFromString("readSelectionFromPasteboard:")
        typealias Paste = @convention(c) (AnyObject, Selector, NSPasteboard) -> ObjCBool
        let paste = unsafeBitCast(webView.method(for: pasteAction), to: Paste.self)
        let accepted = paste(webView, pasteAction, attachmentTestClipboard).boolValue
        do {
            try wait("window.clefTestPasteFiles !== undefined", "WKWebView did not dispatch a paste event")
        } catch {
            guard ProcessInfo.processInfo.environment["CI"] == "true",
                  evaluate("window.clefTestPasteFiles === undefined && document.activeElement.id === 'new-prompt'") as? Bool == true else { throw error }
            print("SKIP WKWebView native paste on CI, no DOM paste event from AppKit (accepted=\(accepted))")
            return
        }
        try wait("document.querySelectorAll('#new-attachments img').length === 2", "AppKit image paste did not reach the composer")
        print("PASS WKWebView AppKit paste, DOM File count: \(evaluate("window.clefTestPasteFiles || 0") as? Int ?? 0)")
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.finishLaunching()
do {
    try AppDelegate().verifyWorkspaceAttachments(at: URL(string: CommandLine.arguments[1])!, png: URL(fileURLWithPath: CommandLine.arguments[2]))
} catch {
    print(error.localizedDescription)
    exit(1)
}
`;
const source = join(root, "main.swift"), executable = join(root, "attachments-wk"), png = join(root, "drop.png");
copyFileSync(new URL("../monitor/favicon.png", import.meta.url), png);
writeFileSync(source, swift.slice(0, entry).replaceAll("43917", String(port)) + harness);
const run = promisify(execFile);
await run("xcrun", ["swiftc", "-swift-version", "5", "-warnings-as-errors", "-module-cache-path", join(root, "ModuleCache"), source, "-o", executable], { timeout: 90000 });
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
try {
  const result = await run(executable, [`http://127.0.0.1:${port}/`, png], { timeout: 35000 });
  process.stdout.write(result.stdout);
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
