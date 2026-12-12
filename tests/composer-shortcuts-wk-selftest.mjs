import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

if (process.platform !== "darwin") {
  console.log("blocked: AppKit and WKWebView require macOS");
  process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), "clef-composer-webkit-"));
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CLAUDE_CONFIG_DIR: join(root, "claude"), CLEF_UPDATER_DISABLED: "1" });
const reserve = createServer();
await new Promise(resolve => reserve.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reserve.address().port);
await new Promise(resolve => reserve.close(resolve));

const swift = readFileSync(new URL("../desktop/Sources/main.swift", import.meta.url), "utf8");
const entry = swift.lastIndexOf("let app = NSApplication.shared");
assert(entry > 0);
const harness = String.raw`
extension AppDelegate {
    func verifyComposerShortcuts(at url: URL) -> Bool {
        buildMenu()
        buildWindow()
        webView.navigationDelegate = nil
        webView.load(URLRequest(url: url))
        func evaluatesTrue(_ script: String) -> Bool {
            var result: Bool?
            webView.evaluateJavaScript(script) { value, _ in result = value as? Bool ?? false }
            let deadline = Date().addingTimeInterval(2)
            while result == nil && Date() < deadline {
                RunLoop.current.run(until: Date().addingTimeInterval(0.02))
            }
            return result == true
        }
        func waitFor(_ script: String) -> Bool {
            let deadline = Date().addingTimeInterval(12)
            while Date() < deadline {
                if evaluatesTrue(script) { return true }
                RunLoop.current.run(until: Date().addingTimeInterval(0.05))
            }
            return false
        }
        guard waitFor("typeof window.__clefComposerShortcut === 'function'") else { return false }
        pageReady = true
        for (key, code, dialog) in [("k", kVK_ANSI_K, "command-palette"), ("/", kVK_ANSI_Slash, "keyboard-shortcuts")] {
            guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.command],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                    characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: UInt16(code)),
                  NSApp.mainMenu?.performKeyEquivalent(with: event) == true,
                  waitFor("document.getElementById('\(dialog)').open") else {
                print("Shortcut did not open \(dialog)")
                return false
            }
        }
        return true
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.finishLaunching()
let delegate = AppDelegate()
exit(delegate.verifyComposerShortcuts(at: URL(string: CommandLine.arguments[1])!) ? 0 : 1)
`;
const source = join(root, "main.swift"), executable = join(root, "shortcuts-test");
writeFileSync(source, swift.slice(0, entry) + harness);
const run = promisify(execFile);
await run("xcrun", ["swiftc", "-swift-version", "5", "-warnings-as-errors", "-module-cache-path", join(root, "ModuleCache"), source, "-o", executable], { timeout: 90000 });

const { server } = await import("../monitor/server.mjs");
await new Promise(resolve => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
try {
  await run(executable, ["http://127.0.0.1:" + server.address().port], { timeout: 35000 });
  console.log("PASS both AppKit key equivalents open the actual monitor dialogs in WKWebView");
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
