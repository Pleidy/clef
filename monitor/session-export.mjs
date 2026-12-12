import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { normalizeAttachments } from "../core/attachments.mjs";
import { saveExport, zipExport } from "./export-files.mjs";

async function* folderEntries(directory, prefix = "") {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + item.name, path = join(directory, item.name);
    if (item.isDirectory()) {
      yield { name, directory: true };
      yield* folderEntries(path, `${name}/`);
    } else if (item.isFile()) yield { name, path };
  }
}

function attachmentWriter(session, directory) {
  const names = new Set();
  return async function writeAttachments(items = []) {
    const attachments = [];
    for (const item of items) {
      const { id, name, mimeType, kind, text, path, size, fileCount } = normalizeAttachments([item], { session })[0];
      const info = { id, name, mimeType, kind, size };
      if (!directory) {
        if (kind === "text") attachments.push({ ...info, text });
        else if (fileCount === undefined) attachments.push({ ...info, encoding: "base64", data: (await readFile(path)).toString("base64") });
        else {
          const entries = [];
          for await (const entry of folderEntries(path)) {
            entries.push(entry.directory ? entry : { name: entry.name, encoding: "base64", data: (await readFile(entry.path)).toString("base64") });
          }
          attachments.push({ ...info, fileCount, entries });
        }
        continue;
      }

      const base = basename(name.replaceAll("\\", "/"));
      const safe = !base || base === "." || base === ".." ? "attachment" : base.replaceAll("\0", "_");
      const extension = extname(safe);
      let filename = safe;
      for (let n = 2; names.has(filename.normalize("NFC").toLowerCase()); n++) filename = `${basename(safe, extension)}-${n}${extension}`;
      names.add(filename.normalize("NFC").toLowerCase());
      const destination = join(directory, filename);
      if (kind === "text") await writeFile(destination, text, { mode: 0o600 });
      else if (fileCount === undefined) await copyFile(path, destination);
      else {
        await mkdir(destination);
        for await (const entry of folderEntries(path)) {
          const target = join(destination, entry.name);
          if (entry.directory) await mkdir(target);
          else await copyFile(entry.path, target);
        }
      }
      const href = encodeURIComponent(filename).replaceAll("(", "%28").replaceAll(")", "%29");
      attachments.push({ ...info, link: `attachments/${href}${fileCount === undefined ? "" : "/"}` });
    }
    return attachments;
  };
}

function toolStep({ id, kind, label, detail, status, exitCode, outputPreview, toolInput }) {
  const result = outputPreview || toolInput?.output || "";
  return { id, kind, label, detail, status, exitCode, output: typeof result === "string" ? result : JSON.stringify(result) };
}

async function exportTurns(turns, includeTools, writeAttachments) {
  const records = [];
  for (const turn of turns) {
    if (turn.hidden || turn.queued || turn.supersededBy || turn.status === "removed") continue;
    const { turnId, index, startedAtMs, completedAtMs, status } = turn;
    const steps = (turn.steps || []).flatMap(step => {
      if (["agentMessage", "userReply"].includes(step.kind)) return [{ id: step.id, kind: step.kind, text: step.detail || step.text || "", phase: step.phase }];
      return includeTools && !["reasoning", "error"].includes(step.kind) ? [toolStep(step)] : [];
    });
    const injections = [];
    for (const item of (turn.injections || []).filter(item => !item.supersededBy)) {
      injections.push({ text: item.text, ts: item.ts, ...(writeAttachments ? { attachments: await writeAttachments(item.attachments) } : {}) });
    }
    records.push({ turnId, index, startedAtMs, completedAtMs, status, userMessage: turn.originalPrompt || turn.userMessage || "",
      finalMessage: turn.finalMessage || turn.latestMessage || "", steps, injections,
      ...(writeAttachments ? { attachments: await writeAttachments(turn.attachments) } : {}) });
  }
  return records;
}

function markdown({ title, providerLabel, turns }) {
  const blocks = [`# ${title}`, providerLabel];
  const links = attachments => (attachments || []).map((item) => `- [${item.name.replace(/[\\[\]]/g, "\\$&").replace(/[\r\n]/g, " ") }](${item.link})`).join("\n");
  for (const turn of turns) {
    blocks.push(`## 第 ${turn.index} 轮`, "### 用户消息", turn.userMessage, links(turn.attachments));
    for (const item of turn.injections) blocks.push("### 用户消息", item.text, links(item.attachments));
    for (const step of turn.steps) {
      if (step.kind === "userReply") blocks.push("### 用户消息", step.text);
      else if (step.kind === "agentMessage") {
        if (step.text !== turn.finalMessage) blocks.push("### 回复", step.text);
      } else {
        const text = [step.detail, step.output].filter(Boolean).join("\n\n");
        const fence = "`".repeat([...text.matchAll(/`+/g)].reduce((n, match) => Math.max(n, match[0].length + 1), 3));
        blocks.push(`#### ${step.label || "工具调用"}`, text ? `${fence}text\n${text}\n${fence}` : "");
      }
    }
    if (turn.finalMessage) blocks.push("### 回复", turn.finalMessage);
  }
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}

export async function exportSession(session, destination, { format, includeTools = true, includeAttachments = true }) {
  if (!["markdown", "json"].includes(format)) throw new Error("请选择 Markdown 或 JSON");
  const zip = format === "markdown" && includeAttachments;
  return saveExport(destination, async (contents, output) => {
    const directory = zip ? join(contents, "attachments") : null;
    if (directory) await mkdir(directory);
    const { sessionId, title, provider, providerLabel, cwd, createdAtMs, updatedAtMs } = session;
    const turns = await exportTurns(session.turns, includeTools, includeAttachments ? attachmentWriter(session, directory) : null);
    const record = { sessionId, title, provider, providerLabel, cwd, createdAtMs, updatedAtMs, turns };
    if (zip) {
      await writeFile(join(contents, `${basename(destination.path, extname(destination.path))}.md`), markdown(record));
      await zipExport(contents, output);
    } else await writeFile(output, format === "json" ? `${JSON.stringify(record, null, 2)}\n` : markdown(record));
  });
}
