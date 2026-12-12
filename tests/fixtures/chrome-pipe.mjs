/** Local-file render/replay checks over Chrome's stdio CDP pipe; no test server. */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function startPipeChrome() {
  const profile = mkdtempSync(join(tmpdir(), "clef-pipe-chrome-"));
  const chrome = spawn(process.env.CLEF_TEST_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless", "--no-sandbox", "--single-process", "--in-process-gpu", "--hide-scrollbars",
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--use-mock-keychain", "--password-store=basic", "--force-color-profile=srgb",
    "--remote-debugging-pipe", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let sequence = 0, buffer = "", errors = "", sessionId;
  const pending = new Map(), exceptions = [];
  const reject = error => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); } pending.clear(); };
  chrome.stderr.on("data", chunk => { errors = (errors + chunk).slice(-2000); });
  chrome.on("error", reject);
  chrome.once("exit", () => reject(Error(`Chrome closed: ${errors}`)));
  chrome.stdio[3].on("error", reject);
  chrome.stdio[4].on("data", chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails);
      const p = pending.get(message.id);
      if (!p) continue;
      pending.delete(message.id); clearTimeout(p.timer);
      message.error ? p.reject(Error(JSON.stringify(message.error))) : p.resolve(message.result);
    }
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const timeout = process.env.CI && method === "Page.captureScreenshot" ? 60000 : 20000;
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, timeout);
    pending.set(id, { resolve, reject, timer });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && !method.startsWith("Target.") ? { sessionId } : {}) }) + "\0");
  });
  try {
    const { targetInfos } = await cdp("Target.getTargets");
    ({ sessionId } = await cdp("Target.attachToTarget", { targetId: targetInfos.find(t => t.type === "page").targetId, flatten: true }));
    await cdp("Page.enable"); await cdp("Runtime.enable");
  } catch (error) { chrome.kill("SIGTERM"); throw error; }
  const evaluate = async expression => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async expression => {
    for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await pause(50); }
    throw Error(`UI timeout: ${expression}`);
  };
  return { cdp, evaluate, waitFor, exceptions, close: () => chrome.kill("SIGTERM") };
}
