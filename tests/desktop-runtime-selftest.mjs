#!/usr/bin/env node
/** Compile Swift, exercise pure release/checksum logic, and inspect download/install contracts. No downloads or App launch. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";

const root = mkdtempSync(join(tmpdir(), "clef-desktop-runtime-"));
const project = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(join(project, file), "utf8");
const swift = read("desktop/Sources/main.swift");
const run = promisify(execFile);
await run("/bin/bash", ["-n", join(project, "scripts/clean-smoke.sh")]);
await run("/bin/sh", ["-n", join(project, "scripts/install.sh")]);
for (const token of ["NODEJS_ORG_MIRROR", "NVM_NODEJS_ORG_MIRROR", "https://nodejs.org/dist/", "SHASUMS256.txt", "timeoutIntervalForRequest = 30", "timeoutIntervalForResource = 300",
  "statusCode == 200", "200 * 1024 * 1024", '".staging-"', "1024 * 1024", "hash.update(data: chunk)", '"--no-xattrs"', 'stem + "/bin/node"', '"-p", "process.versions.node"',
  "Darwin.rename", '"current"', "取消下载", "下载 Node.js", "brew install node", '"current/bin/node"', '"CLEF_NODE_PATH"']) assert(swift.includes(token), token);
assert(swift.includes("next = session.downloadTask(with: url)\n") && !swift.includes("session.downloadTask(with: url) {"));
assert(swift.indexOf("let runtime = try selectNode()") < swift.indexOf("private func downloadNode()"));
const select = swift.slice(swift.indexOf("private func selectNode()"), swift.indexOf("private final class NodeDownloadResult"));
assert(!select.includes("NodeInstaller"), "a working existing Node does not trigger a download");
assert(select.includes("candidates.insert(managed, at: 0)") && select.includes("if standalone"));
assert(select.includes("lexicographicallyPrecedes"));
const sumsRequest = swift.match(/let sums = try request\((.+)\)/)?.[1];
assert.equal(sumsRequest, "sumsURL");
assert(swift.includes('guard let sumsURL = URL(string: "https://nodejs.org/dist/'));
assert(swift.includes('result.response?.url?.scheme != "https"'));
const updateStatus = swift.split("private func updateStartupStatus")[1].split("private func downloadNode")[0];
assert(updateStatus.includes("evaluateJavaScript") && updateStatus.includes("status.textContent") && updateStatus.includes("0.15"));
assert(!updateStatus.includes("loadHTMLString") && !updateStatus.includes("showStartupPage"));
assert(swift.includes('<p id="status">') && swift.includes('webView.url?.absoluteString == "about:blank"'));
assert.match(read("mods/clef-watch/hooks/register.tsx"), /runtime\/current\/bin\/node/);
assert.match(read("mods/clef-watch/hooks/register.tsx"), /y\[0\] - x\[0\].*y\[1\] - x\[1\].*y\[2\] - x\[2\]/);
const partsSource = read("mods/clef-watch/hooks/register.tsx").match(/const parts = \(v: any\) => \{([\s\S]*?)\n    \}/)[1];
const versionParts = vm.runInNewContext(`(v) => {${partsSource}}`);
for (const name of [".DS_Store", "v22", "not-a-version"]) assert(versionParts({ name }).every(Number.isFinite));
const installer = read("scripts/install.sh");
for (const token of ["SHA256SUMS.txt", "shasum -a 256 -c", 'destination="$HOME/Applications"', '[ ! -w "$destination" ]', "releases/latest"]) assert(installer.includes(token));
const { detectInstallContext } = await import("../core/updater.mjs");
const app = join(root, "User Applications/Clef.app"), resources = join(app, "Contents/Resources/clef"); mkdirSync(resources, { recursive: true });
const context = detectInstallContext({ appRoot: resources, installApp: app });
assert.equal(context.mode, "bundle"); assert.equal(context.canSelfUpdate, true);
const sourceRoot = join(root, "source"); mkdirSync(join(sourceRoot, ".git"), { recursive: true });
const denied = detectInstallContext({ appRoot: sourceRoot, installApp: join(root, "missing-parent/Clef.app") });
assert.equal(denied.mode, "git"); assert.equal(denied.canSelfUpdate, false); assert.match(denied.reason, /目录当前不可写/);
const updater = read("core/updater.mjs");
assert(updater.includes('join(dirname(installApp), ".Clef.app.bak")'));
assert(!updater.includes('join("/Applications",') && !updater.includes('"-f", "/Applications/Clef.app'));
const helperFactory = updater.slice(updater.indexOf("function buildDetachedHelperSource()"), updater.indexOf("export function createUpdater"));
const helper = vm.runInNewContext(`(${helperFactory})()`).replace(/^#!.*\n/, "").replace(/^import .*;\n/gm, "");
for (const failure of ["ditto", "swap"]) {
  const target = "/fixture/apps/Clef.app", staged = "/fixture/apps/.Clef.app.new-1234", paths = new Set([target]), removed = [], exits = [];
  const cfg = { mode: "git", installApp: target, appRoot: "/fixture/source", nodePath: "node", gitPath: "git", tag: "v1.1.0", lockFile: "/fixture/lock", statusFile: "/fixture/status" };
  vm.runInNewContext(helper, {
    process: { argv: ["node", "helper", "config"], pid: 1234, exit: (code) => exits.push(code) }, dirname, join,
    readFileSync: () => JSON.stringify(cfg), existsSync: (path) => paths.has(path), writeFileSync() {},
    rmSync: (path) => { removed.push(path); paths.delete(path); },
    renameSync: (from, to) => { if (from === staged && failure === "swap") throw Error("fixture swap failed"); paths.delete(from); paths.add(to); },
    execFileSync: (bin) => { if (bin === "/usr/bin/pgrep") throw Error("not running"); if (bin === "/usr/bin/ditto") { paths.add(staged); if (failure === "ditto") throw Error("fixture copy failed"); } return ""; },
  });
  assert.deepEqual(exits, [1]); assert(removed.includes(staged) && !paths.has(staged) && paths.has(target));
}
console.log("PASS updater git: unwritable App parent disables update; failed copy and swap clean staging and preserve the current App (mocked commands)");
for (const name of ["README.md", "README.zh-CN.md"]) {
  const text = read(name); for (const token of ["scripts/install.sh | sh", "22.13", "Xcode", "--standalone --install", "Intel"]) assert(text.includes(token));
}
console.log("PASS clean Mac step 4 contracts: click-to-download, managed/system order, original PATH, mirror/official checksum, HTTP/timeouts/space/staging/hash/tar/liveness/atomic link/cancel; installer fallback; current bundle updater; bilingual docs");

if (process.platform === "darwin") {
  const env = { ...process.env, HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), NODEJS_ORG_MIRROR: "", NVM_NODEJS_ORG_MIRROR: "" };
  const cache = join(root, "modules"); mkdirSync(cache);
  const { stdout } = await run("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"], { env });
  const flags = ["-swift-version", "5", "-warnings-as-errors", "-sdk", stdout.trim(), "-module-cache-path", cache];
  await run("/usr/bin/xcrun", ["swiftc", ...flags, "-typecheck", join(project, "desktop/Sources/main.swift")], { env, timeout: 120_000, maxBuffer: 512 * 1024 });
  const logic = swift.slice(swift.indexOf("private let serviceURL"), swift.indexOf("private func makeMenuBarIcon"));
  const testFile = join(root, "main.swift"), binary = join(root, "runtime-logic");
  writeFileSync(testFile, `import Foundation\nimport AppKit\nimport Darwin\nimport CryptoKit\n${logic}\n` + String.raw`
    if CommandLine.arguments.dropFirst().first == "big-output" {
      FileHandle.standardOutput.write(Data(repeating: 120, count: 200_000))
      FileHandle.standardError.write(Data(repeating: 121, count: 200_000))
      exit(0)
    }
    if CommandLine.arguments.dropFirst().first == "group" { print("\(getpid()):\(getpgrp())"); exit(0) }
    if CommandLine.arguments.dropFirst().first == "hold" { sleep(30); exit(0) }
    if CommandLine.arguments.dropFirst().first == "tail-output" {
      let child = Process(); child.executableURL = URL(fileURLWithPath: "/bin/sh"); child.arguments = ["-c", "sleep 0.06; printf tail"]
      child.standardOutput = FileHandle.standardOutput; child.standardError = FileHandle.standardError
      try child.run()
      exit(0)
    }
    if CommandLine.arguments.dropFirst().first == "background" {
      let child = Process(); child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]); child.arguments = ["hold"]
      child.standardOutput = FileHandle.standardOutput; child.standardError = FileHandle.standardError
      try child.run(); print(child.processIdentifier); exit(0)
    }
    precondition(!supportedNode("22.12.9") && supportedNode("22.13.0") && supportedNode("24.0.0"))
    precondition(nodeVersionParts("v22.9.0").lexicographicallyPrecedes(nodeVersionParts("v22.20.0")))
    let index = """
    [{"version":"v99.0.0/../../evil","lts":"malformed","files":["osx-arm64-tar"]},
     {"version":"v98.0.0 ?#","lts":"malformed","files":["osx-arm64-tar"]},
     {"version":"v30.0.0","lts":false,"files":["osx-arm64-tar"]},
     {"version":"v28.0.0","lts":"Next","files":["linux-arm64"]},
     {"version":"v27.0.0","lts":"","files":["osx-arm64-tar"]},
     {"version":"v26.14.0","lts":"Lithium","files":["osx-arm64-tar","osx-x64-tar"]},
     {"version":"v22.12.0","lts":"Old","files":["osx-arm64-tar"]}]
    """.data(using: .utf8)!
    private let arm = try latestNodeLTS(index, arch: "arm64"); precondition(arm.version == "v26.14.0")
    private let intel = try latestNodeLTS(index, arch: "x64"); precondition(intel.version == "v26.14.0")
    do { _ = try latestNodeLTS(index, arch: "missing"); fatalError("accepted missing arch") } catch {}
    let name = "node-v26.14.0-darwin-arm64.tar.gz", hash = String(repeating: "a", count: 64)
    let checksum = try nodeChecksum("bad other\n" + hash + "  " + name + "\n", filename: name); precondition(checksum == hash)
    do { _ = try nodeChecksum(hash + " other.tar.gz", filename: name); fatalError("accepted missing checksum") } catch {}
    print("PASS Swift LTS boolean/string, architecture, minimum/semantic version and exact checksum logic")
    private extension NodeInstaller {
      func checkDelegates(_ root: URL) throws {
        defer { session.invalidateAndCancel() }
        let first = session.downloadTask(with: URL(string: "https://fixture.invalid/first")!)
        let second = session.downloadTask(with: URL(string: "https://fixture.invalid/second")!)
        let result = NodeDownloadResult(), nextResult = NodeDownloadResult()
        let destination = root.appendingPathComponent("download-target"), temporary = root.appendingPathComponent("download-temporary")
        downloads[first.taskIdentifier] = (destination, result)
        var messages: [String] = []; progress = { messages.append($0) }
        urlSession(session, downloadTask: second, didWriteData: 50, totalBytesWritten: 50, totalBytesExpectedToWrite: 100)
        precondition(messages.isEmpty)
        urlSession(session, downloadTask: first, didWriteData: 50, totalBytesWritten: 50, totalBytesExpectedToWrite: 100)
        precondition(messages.last?.contains("50%") == true)
        urlSession(session, task: second, didCompleteWithError: nil)
        precondition(result.done.wait(timeout: .now()) == .timedOut)
        try Data("fixture bytes".utf8).write(to: temporary)
        urlSession(session, downloadTask: first, didFinishDownloadingTo: temporary)
        precondition(FileManager.default.fileExists(atPath: destination.path))
        precondition(result.done.wait(timeout: .now()) == .timedOut)
        urlSession(session, task: first, didCompleteWithError: nil)
        precondition(result.done.wait(timeout: .now()) == .success)
        downloads[second.taskIdentifier] = (destination, nextResult)
        urlSession(session, task: first, didCompleteWithError: URLError(.cancelled))
        precondition(nextResult.done.wait(timeout: .now()) == .timedOut)
        urlSession(session, task: second, didCompleteWithError: URLError(.cancelled))
        precondition(nextResult.done.wait(timeout: .now()) == .success && nextResult.error != nil)
        print("PASS Swift delegate progress, task identity, file move, completion ordering and cancellation error; tasks never resumed")
      }
      func checkMirror(_ expected: String) { precondition(mirror == expected) }
    }
  ` + `\nlet fixtureRoot = URL(fileURLWithPath: ${JSON.stringify(root)})\ntry NodeInstaller().checkDelegates(fixtureRoot)\n` + String.raw`
    let runtime = fixtureRoot.appendingPathComponent("runtime-cleanup"), fm = FileManager.default
    for name in ["v24.0.0-old", "v26.14.0-current", ".staging-keep"] { try fm.createDirectory(at: runtime.appendingPathComponent(name), withIntermediateDirectories: true) }
    try fm.createSymbolicLink(atPath: runtime.appendingPathComponent("current").path, withDestinationPath: "v26.14.0-current")
    removeOldNodeRuntimes(runtime)
    precondition(!fm.fileExists(atPath: runtime.appendingPathComponent("v24.0.0-old").path))
    precondition(fm.fileExists(atPath: runtime.appendingPathComponent("current").path) && fm.fileExists(atPath: runtime.appendingPathComponent(".staging-keep").path))
    print("PASS Swift runtime cleanup preserves current target and staging while removing old versions")
    let executable = URL(fileURLWithPath: CommandLine.arguments[0]), environment = ProcessInfo.processInfo.environment
    let largeOutput = try run(executable, ["big-output"], environment: environment, timeout: 5); precondition(largeOutput.count == 200_000)
    let group = try run(executable, ["group"], environment: environment, timeout: 5).split(separator: ":")
    precondition(group.count == 2 && group[0] == group[1], "bootstrap commands use their own process group")
    let started = ProcessInfo.processInfo.systemUptime
    let tail = try run(executable, ["tail-output"], environment: environment, timeout: 3)
    precondition(tail == "tail", "drain short-lived inherited pipe output after the parent exits")
    let holder = try run(executable, ["background"], environment: environment, timeout: 3)
    if let pid = Int32(holder) { kill(pid, SIGKILL) } else { fatalError("missing fixture background PID") }
    precondition(ProcessInfo.processInfo.systemUptime - started < 2)
    let fish = fixtureRoot.appendingPathComponent("fish"), helperDirectory = fixtureRoot.appendingPathComponent("shim-helpers")
    try fm.createDirectory(at: helperDirectory, withIntermediateDirectories: true)
    let script = "#!/bin/sh\ncase \"$2\" in *trap*) exit 7;; esac\nexport PATH='\(helperDirectory.path):/usr/bin:/bin'\nexport __MISE_DIFF='fixture-diff'\nexport FNM_MULTISHELL_PATH='fixture-fnm'\nexport NODEJS_ORG_MIRROR=https://fixture.invalid/dist\nprintf '\\0MARK\\0'; /usr/bin/env -0; printf '\\0MARK\\0'\nsleep 30\n"
    try script.write(to: fish, atomically: true, encoding: .utf8); try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: fish.path)
    let shellStarted = ProcessInfo.processInfo.systemUptime
    let shellEnv = try loginRuntimeEnvironment(fish.path, environment: environment)
    precondition(ProcessInfo.processInfo.systemUptime - shellStarted < 2)
    precondition(shellEnv["PATH"]?.contains(helperDirectory.path) == true && shellEnv["__MISE_DIFF"] == "fixture-diff" && shellEnv["FNM_MULTISHELL_PATH"] == "fixture-fnm")
    cachedNodeMirrors = shellEnv.filter { $0.key == "NODEJS_ORG_MIRROR" }; NodeInstaller().checkMirror("https://fixture.invalid/dist")
    let proxy = environmentWithProxy(["NO_PROXY": ".corp", "no_proxy": ".internal"])
    precondition(proxy["NO_PROXY"]!.hasPrefix(".corp") && proxy["no_proxy"]!.hasPrefix(".internal"))
    for key in ["NO_PROXY", "no_proxy"] { precondition(proxy[key]!.contains("127.0.0.1") && proxy[key]!.contains("localhost")) }
    print("PASS Swift pipes/group, detached output, fish MARK completion, shim environment, cached mirror and loopback proxy bypass")
  `);
  await run("/usr/bin/xcrun", ["swiftc", ...flags, testFile, "-o", binary], { env, timeout: 120_000, maxBuffer: 256 * 1024 });
  const result = await run(binary, [], { env }); assert.match(result.stdout, /PASS Swift LTS/);
  console.log("PASS clean Mac step 4 Swift: warnings-as-errors full typecheck; LTS/version/checksum, delegate progress/completion/task identity and runtime cleanup selfchecks; no network or application install");
}
