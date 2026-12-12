/** Read-only native history. Never feed these records to the bridge live-state reducer. */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { findCodexRolloutPaths, parseCodexRolloutsIncremental } from "../adapters/codex.mjs";
import { getAdapter, getDescriptor } from "../adapters/index.mjs";
import { projectInfo, readHiddenLegacySet, sessionProject, truncateText } from "./store.mjs";
import { addUsage, normalizeUsage } from "./usage.mjs";

let DatabaseSync;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
const ID_RE = /^[0-9a-fA-F-]{8,64}$/;
const UUID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const HEAD_BYTES = 16 * 1024;
const TAIL_BYTES = 64 * 1024;
const CHUNK_BYTES = 256 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/bmp", "image/avif"]);
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const NOISE = new Set(["api-request-blob", "data-flow-records", "attachment", "queue-operation", "file-history-snapshot"]);
const stamp = (st) => `${st.ino}:${st.size}:${st.mtimeMs}`;
const ts = (value) => typeof value === "number" ? (value > 1e12 ? value : value * 1000) : Date.parse(value || "") || 0;
const textContent = (content) => typeof content === "string" ? content : Array.isArray(content)
  ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
const noisy = (rec) => !rec || NOISE.has(rec.type) || rec.isMeta || rec.isCompactSummary ||
  /<task-notification(?:\s|>)/i.test(textContent(rec.message?.content));

function readRange(file, offset, size) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(size);
    let n = 0;
    while (n < size) {
      const got = readSync(fd, buf, n, size - n, offset + n);
      if (!got) break;
      n += got;
    }
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}

function parseWindow(buf, skipFirst) {
  let raw = buf.toString("utf8");
  if (skipFirst) {
    const nl = raw.indexOf("\n");
    raw = nl < 0 ? "" : raw.slice(nl + 1);
  }
  const records = [];
  for (const line of raw.split("\n")) {
    try {
      const record = JSON.parse(line);
      if (record && typeof record === "object" && !Array.isArray(record)) records.push(record);
    } catch {}
  }
  return records;
}

function emptyClaudeState(ino, allTurns) {
  return {
    ino, allTurns, offset: 0, mtimeMs: 0, remainder: Buffer.alloc(0), remainderStart: 0,
    turns: [], current: null, totalTurns: 0, totalCommands: 0, totalFilesChanged: 0,
    assistants: new Map(), tools: new Map(), images: new Map(), seen: new Set(),
    title: "", cwd: "", model: null, bytesRead: 0,
  };
}

// Recursively retain only image locators. No base64 survives in any detail/cache object.
function sanitizeBlocks(content, rec, entry, location) {
  let idx = 0;
  const visit = (blocks) => (Array.isArray(blocks) ? blocks : []).flatMap((block) => {
    if (!block || typeof block !== "object") return [];
    if (block.type === "image") {
      const imageIdx = idx++;
      const mediaType = String(block.source?.media_type || "").toLowerCase();
      if (block.source?.type !== "base64" || !IMAGE_TYPES.has(mediaType) || !UUID_RE.test(rec.uuid || "")) return [];
      const meta = { kind: "nativeClaudeImage", uuid: rec.uuid, idx: imageIdx, mediaType };
      entry.images.set(`${rec.uuid}:${imageIdx}`, { ...location, ino: entry.ino, mediaType });
      return [meta];
    }
    if (block.type === "text") return block.text?.trim() ? [{ type: "text", text: entry.allTurns ? block.text : truncateText(block.text, 100_000) }] : [];
    if (block.type === "thinking") return block.thinking?.trim() ? [{ type: "thinking", thinking: truncateText(block.thinking, 30_000) }] : [];
    if (block.type === "tool_result") return [{
      type: "tool_result", tool_use_id: block.tool_use_id, is_error: Boolean(block.is_error),
      content: typeof block.content === "string" ? (entry.allTurns ? block.content : truncateText(block.content, 12_000)) : visit(block.content),
    }];
    if (block.type === "tool_use") {
      // Inputs can contain image data too; the UI needs a compact textual description only.
      const input = block.input || {};
      const detail = block.name === "Bash" ? input.command : input.file_path || input.path || input.query || input.url;
      return [{ type: "tool_use", id: block.id, name: block.name, detail: truncateText(typeof detail === "string" ? detail : block.name || "tool", 6000) }];
    }
    return [];
  });
  return visit(content);
}

function newTurn(entry, rec) {
  entry.totalTurns++;
  const turn = {
    turnId: rec.uuid || `claude-${entry.totalTurns}`, index: entry.totalTurns, status: "completed",
    startedAtMs: ts(rec.timestamp) || null, lastActivityAtMs: ts(rec.timestamp) || null,
    completedAtMs: ts(rec.timestamp) || null, durationMs: null, userMessage: "", userImages: [],
    latestMessage: "", finalMessage: "", steps: [], deniedActions: [], questionInfo: null,
  };
  entry.turns.push(turn);
  entry.current = turn;
  if (!entry.allTurns && entry.turns.length > 50) {
    const dropped = new Set(entry.turns.splice(0, entry.turns.length - 30));
    // Retain the message-id/usage pair after old render content is trimmed, so
    // session totals and deduplication still cover the complete main thread.
    for (const [id, assistant] of entry.assistants) if (dropped.has(assistant.turn)) entry.assistants.set(id, { usage: assistant.usage });
    for (const [id, tool] of entry.tools) if (dropped.has(tool.turn)) entry.tools.delete(id);
  }
  return turn;
}

function applyClaudeRecord(entry, rec, location) {
  if (rec.type === "custom-title") {
    if (typeof rec.customTitle === "string") entry.title = rec.customTitle;
    return;
  }
  if (noisy(rec)) return;
  if (typeof rec.cwd === "string") entry.cwd = rec.cwd;
  if (typeof rec.requestedModel === "string") entry.model = rec.requestedModel;
  if (rec.type !== "user" && rec.type !== "assistant") return;
  const recordKey = rec.uuid;
  if (recordKey && entry.seen.has(recordKey)) return;
  if (recordKey) entry.seen.add(recordKey);
  const rawContent = rec.message?.content;
  const blocks = typeof rawContent === "string" ? [{ type: "text", text: rawContent }] : sanitizeBlocks(rawContent, rec, entry, location);
  if (!blocks.length && !(rec.type === "assistant" && rec.message?.usage)) return;
  if (rec.message?.model) entry.model = rec.message.model;
  const userBlocks = blocks.filter((b) => b.type === "text" || b.kind === "nativeClaudeImage");
  const turn = rec.type === "user" && userBlocks.length ? newTurn(entry, rec) : entry.current || newTurn(entry, rec);
  const time = ts(rec.timestamp);
  if (time) {
    turn.lastActivityAtMs = time;
    turn.completedAtMs = time;
    if (turn.startedAtMs) turn.durationMs = Math.max(0, time - turn.startedAtMs);
  }
  if (rec.type === "user") {
    if (userBlocks.length) {
      turn.userMessage = userBlocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      turn.userImages = userBlocks.filter((b) => b.kind === "nativeClaudeImage");
    }
    for (const block of blocks.filter((b) => b.type === "tool_result")) {
      const tool = entry.tools.get(block.tool_use_id);
      const output = typeof block.content === "string" ? block.content : textContent(block.content);
      if (tool) {
        tool.step.outputPreview = entry.allTurns ? output : truncateText(output, 6000);
        tool.step.status = block.is_error ? "error" : "completed";
        tool.step.completedAtMs = time || null;
      }
      for (const im of Array.isArray(block.content) ? block.content.filter((b) => b.kind === "nativeClaudeImage") : []) {
        turn.steps.push({ id: `image-${im.uuid}-${im.idx}`, kind: "imageView", label: "工具返回图片", image: im, status: "completed" });
      }
    }
    return;
  }
  const messageId = rec.message?.id || rec.uuid || `assistant-${location.offset}`;
  let assistant = entry.assistants.get(messageId);
  if (!assistant) {
    assistant = { id: messageId, turn, blocks: new Set(), text: [], thinking: [] };
    entry.assistants.set(messageId, assistant);
  }
  if (rec.message?.usage) assistant.usage = rec.message.usage;
  if (!assistant.turn) return; // A late split record for an already trimmed turn.
  // Split assistant records share message.id: merge content into the original message/turn.
  for (const block of blocks) {
    const fingerprint = JSON.stringify(block);
    if (assistant.blocks.has(fingerprint)) continue;
    assistant.blocks.add(fingerprint);
    const owner = assistant.turn;
    if (block.type === "text" || block.type === "thinking") {
      const isText = block.type === "text";
      const parts = isText ? assistant.text : assistant.thinking;
      parts.push(isText ? block.text : block.thinking);
      const key = isText ? "textStep" : "thinkingStep";
      if (!assistant[key]) {
        assistant[key] = { id: `${messageId}:${isText ? "text" : "thinking"}`, kind: isText ? "agentMessage" : "reasoning", label: isText ? "回复内容" : "思考过程", status: "completed" };
        owner.steps.push(assistant[key]);
      }
      assistant[key].detail = parts.join("\n\n");
      assistant[key].completedAtMs = time || null;
      if (isText) owner.finalMessage = owner.latestMessage = assistant[key].detail;
    } else if (block.type === "tool_use") {
      const kind = block.name === "Bash" ? "commandExecution" : ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(block.name) ? "fileChange" : "toolCall";
      if (kind === "commandExecution") entry.totalCommands++;
      if (kind === "fileChange") entry.totalFilesChanged++;
      const step = { id: block.id || `${messageId}:${owner.steps.length}`, kind, label: `${kind === "commandExecution" ? "执行命令" : kind === "fileChange" ? "修改文件" : "调用工具"}: ${block.detail || block.name}`, detail: block.detail, completedAtMs: time || null, status: "completed" };
      owner.steps.push(step);
      entry.tools.set(block.id, { turn: owner, step });
    } else if (block.kind === "nativeClaudeImage") {
      owner.steps.push({ id: `image-${block.uuid}-${block.idx}`, kind: "imageView", label: "回复图片", image: block, status: "completed" });
    }
  }
}

/** Factory also allows isolated fixtures; production defaults always point at native homes. */
export function createNativeSessions({ home = homedir(), hiddenReader = readHiddenLegacySet } = {}) {
  const dbPath = join(home, ".codex", "state_5.sqlite");
  const projectsDir = join(home, ".claude", "projects");
  let codexCache = { signature: "", rows: [] };
  const summaries = new Map();
  const details = new Map();
  const pending = new Map();
  const diagnostics = { summaryBytesRead: 0, detailBytesRead: 0, codexQueries: 0 };

  function codexRows() {
    if (!DatabaseSync) return [];
    let signature;
    try {
      const dbStat = statSync(dbPath);
      let wal = "";
      try { wal = stamp(statSync(`${dbPath}-wal`)); } catch {}
      signature = `${stamp(dbStat)}:${wal}`;
    } catch { return []; }
    if (codexCache.signature === signature) return codexCache.rows;
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      // SELECT * tolerates optional name/model/*_ms columns across native schema revisions.
      const rows = db.prepare("SELECT * FROM threads WHERE archived = 0 AND source IN ('cli', 'vscode', 'exec') ORDER BY updated_at DESC, id DESC").all();
      diagnostics.codexQueries++;
      rows.sort((a, b) => (b.updated_at_ms || ts(b.updated_at)) - (a.updated_at_ms || ts(a.updated_at)));
      codexCache = { signature, rows };
      return rows;
    } catch {
      return codexCache.rows;
    } finally { db?.close(); }
  }

  function claudeFiles() {
    const files = [];
    let dirs;
    try { dirs = readdirSync(projectsDir, { withFileTypes: true }); } catch { return files; }
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      let names;
      const parent = join(projectsDir, dir.name);
      try { names = readdirSync(parent, { withFileTypes: true }); } catch { continue; }
      for (const file of names) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const id = basename(file.name, ".jsonl");
        if (!ID_RE.test(id)) continue;
        const filePath = join(parent, file.name);
        try { files.push({ id, filePath, st: statSync(filePath) }); } catch {}
      }
    }
    files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs || a.filePath.localeCompare(b.filePath));
    // A moved project can leave a duplicate UUID; keep its newest top-level file.
    return [...new Map(files.slice().reverse().map((f) => [f.id, f])).values()].sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  }

  function summary(file) {
    const signature = stamp(file.st);
    const cached = summaries.get(file.filePath);
    if (cached?.signature === signature) return cached.value;
    const head = readRange(file.filePath, 0, Math.min(HEAD_BYTES, file.st.size));
    const start = Math.max(head.length, file.st.size - TAIL_BYTES);
    const tail = start < file.st.size ? readRange(file.filePath, start, file.st.size - start) : Buffer.alloc(0);
    diagnostics.summaryBytesRead += head.length + tail.length;
    const value = { cwd: "", title: "", prompt: "", model: null };
    // Metadata often precedes a large image in a single line that exceeds the head window.
    for (const key of ["cwd", "requestedModel"]) {
      const match = head.toString("utf8").match(new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`));
      if (match) try { value[key === "cwd" ? "cwd" : "model"] = JSON.parse(match[1]); } catch {}
    }
    for (const rec of [...parseWindow(head, false), ...parseWindow(tail, start > 0)]) {
      if (rec.type === "custom-title" && typeof rec.customTitle === "string") value.title = rec.customTitle;
      if (rec.type === "last-prompt") value.prompt = typeof rec.lastPrompt === "string" ? rec.lastPrompt : typeof rec.prompt === "string" ? rec.prompt : "";
      if (noisy(rec)) continue;
      if (typeof rec.cwd === "string") value.cwd = rec.cwd;
      if (rec.requestedModel || rec.message?.model) value.model = rec.requestedModel || rec.message.model;
      if (rec.type === "user") {
        const prompt = textContent(rec.message?.content).trim();
        if (prompt) value.prompt = truncateText(prompt, 220);
      }
    }
    const parsed = details.get(file.filePath);
    if (parsed?.mtimeMs === file.st.mtimeMs && parsed.title) value.title = parsed.title;
    summaries.set(file.filePath, { signature, value });
    if (summaries.size > 100) summaries.delete(summaries.keys().next().value);
    return value;
  }

  function record(provider, id, values) {
    const project = projectInfo(values.cwd);
    return {
      sessionId: id, nativeSessionId: id, provider, providerLabel: getDescriptor(provider).label,
      masterCaller: "native", masterCallerLabel: "本机", masterSessionId: "", masterTitle: "",
      source: "native", readonlyNative: true, status: "completed", legacy: false,
      deniedCount: 0, questionInfo: null, currentStep: { kind: "done", label: "本机原生历史" },
      totalTurns: 0, totalCommands: 0, totalFilesChanged: 0,
      ...values,
      project: project.name, projectRoot: project.root, projectRootExists: project.exists,
      ...sessionProject(values, project),
      takeoverCommand: getAdapter(provider).takeoverCommand(id, values.cwd, true),
    };
  }
  const codexRecord = (row) => record("codex", row.id, {
    title: row.name || truncateText(row.title || row.first_user_message || `Codex ${row.id.slice(0, 8)}`, 100),
    cwd: row.cwd || "", project: basename(row.cwd || "") || "无", model: row.model || null,
    effort: row.reasoning_effort || null, lastPreview: truncateText(row.preview || row.first_user_message || "", 160),
    createdAtMs: row.created_at_ms || ts(row.created_at), updatedAtMs: row.updated_at_ms || ts(row.updated_at),
    usage: normalizeUsage("codex", row.tokens_used),
  });
  const claudeRecord = (file) => {
    const s = summary(file);
    const parsed = details.get(file.filePath);
    return record("claude", file.id, {
      title: s.title || truncateText(s.prompt.replace(/\s+/g, " "), 80) || `Claude ${file.id.slice(0, 8)}`,
      cwd: s.cwd, project: basename(s.cwd || "") || "无", model: s.model, lastPreview: truncateText(s.prompt, 160),
      createdAtMs: file.st.birthtimeMs || file.st.mtimeMs, updatedAtMs: file.st.mtimeMs, fileSize: file.st.size,
      usage: parsed?.mtimeMs === file.st.mtimeMs ? parsed.usage : null,
    });
  };

  function candidates(excludeIds = new Set()) {
    const hidden = hiddenReader();
    const allowed = (id) => !hidden.has(id) && !excludeIds.has(id);
    return { codex: codexRows().filter((row) => allowed(row.id)), claude: claudeFiles().filter((file) => allowed(file.id)) };
  }

  function list({ excludeIds = new Set(), limitPerProvider = 30, provider = "all" } = {}) {
    const raw = candidates(excludeIds);
    const counts = { codex: raw.codex.length, claude: raw.claude.length };
    const sessions = [
      ...(provider === "all" || provider === "codex" ? raw.codex.slice(0, limitPerProvider).map(codexRecord) : []),
      ...(provider === "all" || provider === "claude" ? raw.claude.slice(0, limitPerProvider).map(claudeRecord) : []),
    ];
    return { sessions, counts };
  }

  function find(id) {
    if (!ID_RE.test(id) || hiddenReader().has(id)) return null;
    const row = codexRows().find((r) => r.id === id);
    if (row) return { provider: "codex", row, meta: codexRecord(row) };
    const file = claudeFiles().find((f) => f.id === id);
    return file ? { provider: "claude", file, meta: claudeRecord(file) } : null;
  }

  async function parseClaude(file, allTurns = false) {
    const key = allTurns ? `${file.filePath}\0full` : file.filePath;
    if (pending.has(key)) return pending.get(key);
    const work = (async () => {
      const fh = await open(file.filePath, "r");
      try {
        const st = await fh.stat();
        let entry = allTurns ? null : details.get(file.filePath);
        if (!entry || entry.ino !== st.ino || st.size < entry.offset || (st.size === entry.offset && entry.mtimeMs !== st.mtimeMs)) entry = emptyClaudeState(st.ino, allTurns);
        entry.bytesRead = 0;
        if (entry.offset < st.size) {
          const buf = Buffer.allocUnsafe(CHUNK_BYTES);
          while (entry.offset < st.size) {
            const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, st.size - entry.offset), entry.offset);
            if (!bytesRead) break;
            const start = entry.remainder.length ? entry.remainderStart : entry.offset;
            const chunk = entry.remainder.length ? Buffer.concat([entry.remainder, buf.subarray(0, bytesRead)]) : Buffer.from(buf.subarray(0, bytesRead));
            entry.offset += bytesRead;
            entry.bytesRead += bytesRead;
            diagnostics.detailBytesRead += bytesRead;
            let from = 0, nl;
            while ((nl = chunk.indexOf(10, from)) >= 0) {
              try { applyClaudeRecord(entry, JSON.parse(chunk.subarray(from, nl).toString("utf8")), { offset: start + from, length: nl - from }); } catch {}
              from = nl + 1;
            }
            entry.remainder = Buffer.from(chunk.subarray(from));
            entry.remainderStart = start + from;
          }
          // Do not cache an incomplete base64 line; rewind to its byte offset for the next append.
          if (entry.remainder.length) {
            try {
              const rec = JSON.parse(entry.remainder.toString("utf8"));
              applyClaudeRecord(entry, rec, { offset: entry.remainderStart, length: entry.remainder.length });
              entry.remainder = Buffer.alloc(0);
            } catch {
              entry.offset = entry.remainderStart;
              entry.remainder = Buffer.alloc(0);
            }
          }
        }
        entry.mtimeMs = st.mtimeMs;
        const usage = [...entry.assistants.values()].reduce((sum, assistant) => addUsage(sum, normalizeUsage("claude", assistant.usage)), null);
        entry.usage = usage ? { ...usage, mainThreadOnly: true } : null;
        const cachedSummary = summaries.get(file.filePath);
        if (cachedSummary?.signature === stamp(st) && entry.title) cachedSummary.value.title = entry.title;
        if (!allTurns) {
          details.delete(file.filePath);
          details.set(file.filePath, entry);
          if (details.size > 16) details.delete(details.keys().next().value);
        }
        return entry;
      } finally { await fh.close(); }
    })();
    pending.set(key, work);
    try { return await work; } finally { pending.delete(key); }
  }

  async function detail(id, { allTurns = false } = {}) {
    const found = find(id);
    if (!found) return null;
    if (found.provider === "codex") {
      const paths = findCodexRolloutPaths(id, found.row.rollout_path);
      const timeline = parseCodexRolloutsIncremental(id, paths, { allTurns });
      return { ...found.meta, ...timeline, usage: timeline.usage || found.meta.usage, turns: timeline.turns.map((t) => ({ ...t, status: "completed" })), source: "native", readonlyNative: true, status: "completed", questionInfo: null };
    }
    const entry = await parseClaude(found.file, allTurns);
    const last = entry.turns.at(-1);
    const cwd = entry.cwd || found.meta.cwd;
    return {
      ...found.meta, ...sessionProject({ cwd }), title: entry.title || found.meta.title, cwd, model: entry.model || found.meta.model,
      takeoverCommand: getAdapter(found.provider).takeoverCommand(id, cwd), turns: allTurns ? entry.turns : entry.turns.slice(-20),
      totalTurns: entry.totalTurns, totalCommands: entry.totalCommands, totalFilesChanged: entry.totalFilesChanged,
      fileSize: found.file.st.size, lastPreview: truncateText(last?.finalMessage || found.meta.lastPreview, 160),
      lastTurnStepsCount: last?.steps.length || 0, bytesRead: entry.bytesRead,
      usage: entry.usage,
    };
  }

  async function readImage(id, uuid, idx) {
    if (!UUID_RE.test(uuid || "") || !/^\d{1,6}$/.test(String(idx))) return { status: 400, error: "无效的图片定位" };
    const found = find(id);
    if (found?.provider !== "claude") return { status: 404, error: "原生 Claude 会话不存在" };
    const entry = await parseClaude(found.file);
    const locator = entry.images.get(`${uuid}:${Number(idx)}`);
    if (!locator) return { status: 404, error: "图片不存在" };
    const fh = await open(found.file.filePath, "r");
    try {
      const st = await fh.stat();
      if (st.ino !== locator.ino || st.size < locator.offset + locator.length) return { status: 409, error: "会话文件已变更" };
      if (locator.length > 64 * 1024 * 1024) return { status: 413, error: "图片记录过大" };
      const buf = Buffer.allocUnsafe(locator.length);
      let n = 0;
      while (n < buf.length) {
        const r = await fh.read(buf, n, buf.length - n, locator.offset + n);
        if (!r.bytesRead) break;
        n += r.bytesRead;
      }
      const rec = JSON.parse(buf.subarray(0, n).toString("utf8"));
      if (rec.uuid !== uuid) return { status: 409, error: "图片记录已变更" };
      const images = [];
      const visit = (blocks) => { for (const b of Array.isArray(blocks) ? blocks : []) { if (b?.type === "image") images.push(b); else if (b?.type === "tool_result") visit(b.content); } };
      visit(rec.message?.content);
      const image = images[Number(idx)];
      const mime = String(image?.source?.media_type || "").toLowerCase();
      if (image?.source?.type !== "base64" || !IMAGE_TYPES.has(mime)) return { status: 403, error: "不支持的图片类型（SVG 已禁用）" };
      const data = image.source.data;
      if (typeof data !== "string" || data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return { status: 413, error: "图片格式无效或超过 25 MB" };
      const body = Buffer.from(data, "base64");
      if (body.length > MAX_IMAGE_BYTES) return { status: 413, error: "图片超过 25 MB" };
      return { status: 200, mime, body };
    } finally { await fh.close(); }
  }

  return { list, find, detail, readImage, diagnostics };
}

export const nativeSessions = createNativeSessions();
