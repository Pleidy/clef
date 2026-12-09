/** Isolated headless Chrome/CDP for real monitor page assertions and PNG exports. */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function startTestChrome() {
  const bin = process.env.CLEF_TEST_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const profile = mkdtempSync(join(tmpdir(), "clef-v9-chrome-"));
  const chrome = spawn(bin, ["--headless", "--no-sandbox", "--single-process", "--in-process-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--use-mock-keychain", "--password-store=basic", "--force-color-profile=srgb", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let errors = ""; chrome.stderr.on("data", (chunk) => { errors = (errors + chunk).slice(-2000); });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const activePort = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 150 && !existsSync(activePort); i++) {
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error(`Chrome stopped: ${errors}`);
    await pause(100);
  }
  if (!existsSync(activePort)) { chrome.kill("SIGTERM"); throw new Error(`Chrome DevTools unavailable: ${errors}`); }
  const port = Number(readFileSync(activePort, "utf8").split("\n")[0]);
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(pages.find((page) => page.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0; const pending = new Map(), exceptions = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await pause(100); }
    throw new Error(`UI timeout: ${expression}`);
  };
  await cdp("Page.enable"); await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  return { cdp, evaluate, waitFor, pause, exceptions, close() { socket.close(); chrome.kill("SIGTERM"); } };
}
