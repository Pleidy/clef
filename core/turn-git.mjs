import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { getAdapter } from "../adapters/index.mjs";
import { checkpointDiff, readCheckpoint } from "./checkpoints.mjs";
import { gitExecutable } from "./git.mjs";
import { prepareWorkerCommand } from "./launch-context.mjs";
import { persistWorktreeIsolation } from "./runner.mjs";
import { redactCredentialText } from "./session-interactions.mjs";
import { cliExecutionEnv, cliSearchDirs, executableExists, loginShellEnv } from "./shell.mjs";
import { appendEvent, eventsPath, getSessionMeta, parseBridgeEventsIncremental, readSettings } from "./store.mjs";

const exec = promisify(execFile);
const busy = new Set();
const pathspec = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const pathInput = (paths) => paths.join("\0") + "\0";
const ghExecutable = () => cliSearchDirs({ env: cliExecutionEnv() }).map((dir) => join(dir, "gh")).find(executableExists);
const turnRecord = ({ sessionId, provider }, turnId) => parseBridgeEventsIncremental(eventsPath(sessionId), provider, { allTurns: true }).turns.find((turn) => turn.turnId === turnId);

function redact(text, secrets = []) {
  return redactCredentialText(text, secrets).replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@");
}

async function run(bin, args, { cwd, env, input, failure }) {
  const pending = exec(bin, args, { cwd, env, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  pending.child.stdin?.on("error", () => {});
  pending.child.stdin?.end(input);
  try { return (await pending).stdout; }
  catch (error) { throw new Error(failure || error.stderr?.trim() || error.stdout?.trim() || "命令执行失败"); }
}

async function generateMessage(meta, turnId, cwd) {
  const adapter = getAdapter(meta.provider);
  if (!adapter) throw new Error("找不到此会话的执行端");
  const diff = await checkpointDiff(meta.sessionId, turnId);
  const changes = diff.files.map(({ path, diff, added, removed }) => `${path} (+${added}/−${removed})\n${diff}`).join("\n");
  const prompt = `请根据这轮差异生成一条简短的 Git 提交说明。只返回提交说明。资料已在下方，请勿调用工具或修改文件。\n\n${changes.slice(0, 20000)}`;
  const { cmdSpec, childEnv, secrets } = await prepareWorkerCommand(adapter, {
    sessionId: meta.sessionId, turnId: randomUUID(), provider: meta.provider, customProviderId: meta.customProviderId,
    cwd, prompt, model: meta.requestedModel ?? meta.model ?? "", effort: meta.requestedEffort ?? meta.effort ?? "",
    mode: "new", role: "worker", readOnly: true, headless: true, allowMasterOrchestration: false,
  }, { parentEnv: { ...process.env, AGENT_BRIDGE_ROLE: "worker", CLEF_READ_ONLY: "1" } });
  const output = await run(cmdSpec.bin, cmdSpec.args, { cwd: cmdSpec.cwd, env: childEnv, input: cmdSpec.stdinText ?? undefined, failure: "执行端未能生成提交说明" });
  const context = { finalMessage: "", lastMessage: "", deniedActions: [] };
  for (const line of output.split("\n")) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    adapter.parseStreamLine(event, context);
  }
  const message = (context.finalMessage || context.lastMessage).trim();
  if (!message || context.isError) throw new Error("执行端未能生成提交说明");
  return redact(message, secrets);
}

export async function turnGitCommand({ action, sessionId, turnId, branch: requestedBranch, message, push, pr }) {
  try {
    const meta = getSessionMeta(sessionId), checkpoint = meta && readCheckpoint(sessionId, turnId);
    if (!meta || meta.deletedUntil || !checkpoint?.complete || !checkpoint.files.length) throw new Error("找不到本轮改动");
    const cwd = realpathSync(meta.cwd || checkpoint.cwd);
    if (action === "generate") return { ok: true, message: await generateMessage(meta, turnId, cwd) };

    await loginShellEnv().catch(() => {});
    const env = { ...cliExecutionEnv(), GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
    const bin = gitExecutable();
    if (!bin) throw new Error("未检测到 Git");
    const repo = (await run(bin, ["rev-parse", "--show-toplevel"], { cwd, env, failure: "会话工作目录不在 Git 仓库中" })).replace(/\n$/, "");
    const git = (args, input) => run(bin, ["--literal-pathspecs", ...args], { cwd: repo, env, input });
    const currentBranch = () => git(["symbolic-ref", "--quiet", "--short", "HEAD"]).then((text) => text.trim(), () => "");
    const hasIdentity = () => Promise.all([git(["var", "GIT_AUTHOR_IDENT"]), git(["var", "GIT_COMMITTER_IDENT"])]).then(() => true, () => false);
    if (action === "prepare") return { ok: true, branch: await currentBranch(), identityMissing: !await hasIdentity(), hasGh: Boolean(ghExecutable()) };
    if (action !== "submit" && action !== "retry") throw new Error("无效的提交操作");
    if (busy.has(repo)) throw new Error("此工作树正在处理提交，请稍后重试");

    busy.add(repo);
    try {
      const turn = turnRecord(meta, turnId);
      let receipt = turn?.gitReceipt;
      const save = (patch) => {
        receipt = { ...receipt, ...patch, updatedAtMs: Date.now() };
        appendEvent(sessionId, { type: "turn.git", turnId, receipt });
      };
      if (!receipt) {
        if (action !== "submit" || !turn || turn.changesRestored) throw new Error("找不到待提交的本轮改动");
        if (typeof message !== "string" || !message.trim()) throw new Error("请输入提交说明");
        if (typeof requestedBranch !== "string" || !requestedBranch.trim()) throw new Error("请输入分支名");
        if (!await hasIdentity()) return { ok: false, identityMissing: true };
        const branch = requestedBranch.trim();
        await git(["check-ref-format", `refs/heads/${branch}`]);
        const paths = new Set(checkpoint.files.map(({ path }) => join(relative(repo, cwd), path)));
        const status = (await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"])).split("\0");
        const selected = status.filter((line) => paths.has(line.slice(3)));
        if (!selected.length) throw new Error("本轮文件没有待提交的改动");
        if (branch !== await currentBranch()) {
          await git(["switch", "-c", branch]);
          const isolation = meta.isolation;
          if (isolation?.worktree) persistWorktreeIsolation(isolation.worktree, { ...isolation, branch });
        }
        const untracked = selected.filter((line) => line.startsWith("?? ")).map((line) => line.slice(3));
        if (untracked.length) await git(["add", "--intent-to-add", ...pathspec], pathInput(untracked));
        await git(["commit", "--only", "-m", message.trim(), ...pathspec], pathInput(selected.map((line) => line.slice(3))));
        const hash = (await git(["rev-parse", "HEAD"])).trim();
        save({ hash, branch, pushRequested: push === true || pr === true, prRequested: pr === true });
      } else if (action === "submit") return { ok: true, receipt };

      let step;
      try {
        if (receipt.pushRequested && !receipt.pushed) {
          step = "push";
          const ref = `refs/heads/${receipt.branch}`;
          const synced = action === "retry" && await git(["merge-base", "--is-ancestor", receipt.hash, ref]).then(() => true, () => false);
          await git(["push", "origin", `${synced ? ref : receipt.hash}:${ref}`]);
          save({ pushed: true, error: "", failedStep: "" });
        }
        if (receipt.prRequested && !receipt.prUrl) {
          step = "pr";
          const gh = ghExecutable();
          if (!gh) {
            save({ failedStep: step, noGh: true, error: "" });
            return { ok: false, receipt };
          }
          const base = (await run(gh, ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], { cwd: repo, env })).trim();
          if (!base) throw new Error("无法确定仓库默认分支");
          const [title, ...body] = (await git(["show", "-s", "--format=%B", receipt.hash])).trim().split("\n");
          const output = await run(gh, ["pr", "create", "--head", receipt.branch, "--base", base, "--title", title, "--body", body.join("\n").trim()], { cwd: repo, env });
          const prUrl = output.trim().split(/\s+/).find((value) => /^https?:\/\//i.test(value));
          if (!prUrl) throw new Error("GitHub CLI 未返回 PR 链接");
          save({ prUrl, base, error: "", failedStep: "", noGh: false });
        }
      } catch (error) {
        save({ failedStep: step, noGh: false, error: redact(error.message, readSettings().customProviders.map((provider) => provider.apiKey)) });
        return { ok: false, receipt };
      }
      return { ok: true, receipt };
    } finally { busy.delete(repo); }
  } catch (error) {
    return { ok: false, error: redact(error.message, readSettings().customProviders.map((provider) => provider.apiKey)) };
  }
}
