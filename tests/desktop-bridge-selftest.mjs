/** Old binaries, concurrent notifications and background error feedback; no port or native app. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app = readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8");
const source = app.slice(app.indexOf("  const unsupportedDesktopActions"), app.indexOf("  function syncDesktop"));
function bridge(postMessage) {
  const feedback = [], context = vm.createContext({ nativeHandler: { postMessage }, desktopFeedback: message => feedback.push(message) });
  vm.runInContext(`${source}; globalThis.call = desktopCall;`, context);
  return { call: context.call, feedback };
}
{
  const calls = [], old = bridge(async body => { calls.push(body); throw Error("未知操作或包含不允许的字段"); });
  for (const action of ["getWindowState", "updateBadge", "notify"]) {
    await Promise.all([old.call(action, { sessionId: "a" }), old.call(action, { sessionId: "b" })]);
    await old.call(action);
    assert.equal(calls.filter(body => body.action === action).length, 1);
  }
  assert.equal(old.feedback.length, 0);
  await old.call("pickDirectory"); await old.call("pickDirectory");
  assert.equal(calls.filter(body => body.action === "pickDirectory").length, 1);
  assert(old.feedback.every(message => message === "桌面应用版本较旧，请更新 Clef 应用"));
  console.log("PASS legacy bridge probes once/action and suppresses automatic feedback; user actions get upgrade guidance");
}
{
  const calls = [], current = bridge(async body => { calls.push(body); return body.sessionId || body.running; });
  assert.deepEqual(await Promise.all([current.call("notify", { sessionId: "a" }), current.call("notify", { sessionId: "b" })]), ["a", "b"]);
  assert.deepEqual(await Promise.all([current.call("updateBadge", { running: 1 }), current.call("updateBadge", { running: 2 })]), [1, 2]);
  assert.equal(calls.filter(body => body.action === "notify").length, 2);
  assert.equal(calls.filter(body => body.action === "updateBadge").length, 2);
  assert.equal(current.feedback.length, 0);
  console.log("PASS supported bridge preserves distinct concurrent notification and badge payloads");
}
