import { randomUUID } from "node:crypto";
import {
  cpSync, createReadStream, createWriteStream, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { STATE_DIR } from "./store-base.mjs";

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENTS = 20;
const FOLDER_TYPE = "application/x-clef-folder";
const TOO_LARGE = "超过单个附件 50 MB 上限";
const invalid = () => Error("附件格式无效");

function attachmentLocation(session, { project = !session?.noProject && Boolean(session?.cwd) } = {}) {
  if (session && !/^[a-zA-Z0-9_-]{1,120}$/.test(session.sessionId)) throw invalid();
  return project
    ? { base: resolve(session.cwd), dirs: [".clef", "attachments", session.sessionId] }
    : { base: resolve(STATE_DIR), dirs: ["attachments", session?.sessionId || ".pending"] };
}

function ensureAttachmentDirectory(session) {
  const { base, dirs } = attachmentLocation(session);
  if (base === resolve(STATE_DIR)) mkdirSync(base, { recursive: true, mode: 0o700 });
  let path = realpathSync(base);
  for (const dir of dirs) {
    path = join(path, dir);
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST" || !lstatSync(path).isDirectory()) throw error; }
    if (dir === ".clef") {
      const ignore = join(path, ".gitignore");
      const stat = lstatSync(ignore, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw Error("无法写入 .clef/.gitignore");
      const content = stat && readFileSync(ignore, "utf8");
      if (content !== "*" && content !== "*\n") writeFileSync(ignore, "*\n", { mode: 0o600 });
    }
  }
  return path;
}

function safePath(location, name = "") {
  const canonical = join(realpathSync(location.base), ...location.dirs, name);
  return realpathSync(canonical) === canonical ? canonical : "";
}

function allowedPath(path, session, staged) {
  if (typeof path !== "string" || !isAbsolute(path)) return "";
  const locations = session ? sessionAttachmentLocations(session) : [];
  if (staged) locations.push(attachmentLocation());
  for (const location of locations) {
    try {
      const candidate = safePath(location, basename(path));
      if (candidate && (candidate === path || path === join(location.base, ...location.dirs, basename(path)))) return candidate;
    } catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
  }
  return "";
}

function sessionAttachmentLocations(session) {
  const locations = [attachmentLocation(session, { project: false })];
  for (const cwd of new Set([session.cwd, ...(session.attachmentCwds || [])].filter(Boolean)))
    locations.push(attachmentLocation({ ...session, cwd }, { project: true }));
  return locations;
}

const validName = (name) => typeof name === "string" && name && !/[\/\\\0]/.test(name) && name !== "." && name !== "..";
const mime = (value) => /^[\w.+-]+\/[\w.+-]+$/.test(value || "") ? value.toLowerCase() : "application/octet-stream";

function* directoryEntries(root, relative = "") {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      yield { name, directory: true };
      yield* directoryEntries(root, name);
    } else if (entry.isFile()) {
      yield { name, size: lstatSync(join(root, name)).size };
    }
  }
}

function folderSize(entries) {
  return entries.reduce(({ size, fileCount }, entry) => entry.directory ? { size, fileCount } : { size: size + entry.size, fileCount: fileCount + 1 }, { size: 0, fileCount: 0 });
}

function checkSize(size) {
  if (size > MAX_ATTACHMENT_BYTES) throw Object.assign(Error(TOO_LARGE), { status: 413, size });
}

export function normalizeAttachments(items = [], { session, staged = false } = {}) {
  if (!Array.isArray(items)) throw invalid();
  if (items.length > MAX_ATTACHMENTS) throw Error("每条消息最多添加 20 个附件。移除一个后可继续添加。");
  return items.map((item) => {
    if (!item || typeof item.name !== "string") throw invalid();
    if ((item.kind === "text" || !item.kind) && typeof item.text === "string") {
      const size = Buffer.byteLength(item.text);
      checkSize(size);
      return { id: String(item.id || ""), name: item.name, text: item.text, mimeType: "text/plain", size, kind: "text" };
    }
    const { id, name, kind } = item, mimeType = mime(item.mimeType);
    if (!/^[a-f\d-]{36}$/i.test(id) || !validName(name) || !["image", "file"].includes(kind) || (kind === "image") !== mimeType.startsWith("image/")) throw invalid();
    const path = allowedPath(item.path, session, staged);
    if (!path || basename(path) !== `${id}-${name}`) throw Error("附件路径不在会话的附件目录内");
    const stat = lstatSync(path);
    if (stat.isDirectory() && kind === "file" && mimeType === FOLDER_TYPE) {
      const folder = folderSize([...directoryEntries(path)]);
      checkSize(folder.size);
      return { id, name, mimeType, path, kind, ...folder };
    }
    if (!stat.isFile() || mimeType === FOLDER_TYPE) throw invalid();
    checkSize(stat.size);
    return { id, name, mimeType, size: stat.size, path, kind };
  });
}

/** New drafts are staged until the session has a working directory and an ID. */
export function storeSessionAttachments(items, session, { move = false } = {}) {
  if (!items.some((item) => item.path)) return items;
  const directory = ensureAttachmentDirectory(session);
  const copied = new Map(), moved = new Map();
  let placed;
  try {
    placed = items.map((item) => {
      if (!item.path || dirname(item.path) === directory) return item;
      const path = join(directory, basename(item.path));
      if (!lstatSync(path, { throwIfNoEntry: false })) {
        if (move) {
          try { renameSync(item.path, path); moved.set(item.path, path); return { ...item, path }; }
          catch (error) { if (error.code !== "EXDEV") throw error; }
        }
        copied.set(item.path, path);
        cpSync(item.path, path, { recursive: true, force: false, errorOnExist: true });
      }
      return { ...item, path };
    });
  } catch (error) {
    for (const path of copied.values()) rmSync(path, { recursive: true, force: true });
    for (const [original, path] of moved) renameSync(path, original);
    throw error;
  }
  if (move) for (const path of copied.keys()) rmSync(path, { recursive: true, force: true });
  return placed;
}

export function deleteSessionAttachments(session) {
  for (const location of sessionAttachmentLocations(session)) {
    try {
      const path = safePath(location);
      if (path) rmSync(path, { recursive: true, force: true });
    } catch (error) { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error; }
  }
}

export function attachmentImage(path, mimeType, session) {
  const filePath = allowedPath(path, session, !session), type = mime(mimeType);
  if (!filePath || !type.startsWith("image/") || !lstatSync(filePath).isFile()) return null;
  return { filePath, mimeType: type };
}

async function writeAttachmentFile(path, chunks) {
  await pipeline(chunks, createWriteStream(path, { flags: "wx", mode: 0o600 }));
}

// A folder body is a four-byte manifest length, JSON entries, then each file's raw bytes.
// Directories have no file payload. The same request streams every file under one attachment.
async function uploadFolder(req, path) {
  const stream = req.iterator({ destroyOnReturn: false });
  let buffer = Buffer.alloc(0);
  async function* take(size) {
    while (size > 0) {
      if (!buffer.length) {
        const next = await stream.next();
        if (next.done) throw invalid();
        buffer = next.value;
      }
      const count = Math.min(size, buffer.length);
      yield buffer.subarray(0, count);
      buffer = buffer.subarray(count);
      size -= count;
    }
  }
  const integer = Buffer.concat(await Array.fromAsync(take(4))).readUInt32BE();
  checkSize(integer);
  const entries = JSON.parse(Buffer.concat(await Array.fromAsync(take(integer))).toString("utf8"));
  if (!Array.isArray(entries) || entries.some((item) => !item || typeof item.name !== "string" || !item.name.split("/").every(validName) || (!item.directory && (!Number.isSafeInteger(item.size) || item.size < 0)))) throw invalid();
  const counts = folderSize(entries);
  checkSize(counts.size);
  mkdirSync(path, { mode: 0o700 });
  for (const item of entries) {
    const target = join(path, item.name);
    if (item.directory) mkdirSync(target, { recursive: true, mode: 0o700 });
    else {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      await writeAttachmentFile(target, take(item.size));
    }
  }
  if (buffer.length || !(await stream.next()).done) throw invalid();
  return counts;
}

// Only the native shell can issue a grant for paths selected in a user drag or paste.
function consumeDesktopGrant(id) {
  if (!/^[a-f\d-]{36}$/i.test(id)) throw invalid();
  const path = join(STATE_DIR, "attachments", ".desktop", id);
  const grant = JSON.parse(readFileSync(path, "utf8"));
  rmSync(path);
  return grant;
}

export async function uploadAttachment(req, params, session) {
  const key = params.get("desktop");
  const source = key ? consumeDesktopGrant(key) : null;
  const name = source?.name || params.get("name"), id = randomUUID();
  if (!validName(name)) throw invalid();
  const mimeType = mime(source?.mimeType || params.get("mimeType") || req.headers["content-type"]);
  const kind = mimeType.startsWith("image/") ? "image" : "file";
  const directory = ensureAttachmentDirectory(session);
  const path = join(directory, `${id}-${name}`);
  let size = 0, fileCount;
  try {
    if (mimeType === FOLDER_TYPE) {
      if (source) {
        const entries = [...directoryEntries(source.path)];
        ({ size, fileCount } = folderSize(entries));
        checkSize(size);
        mkdirSync(path, { mode: 0o700 });
        for (const item of entries) {
          const target = join(path, item.name);
          if (item.directory) mkdirSync(target, { mode: 0o700 });
          else await writeAttachmentFile(target, createReadStream(join(source.path, item.name)));
        }
      } else ({ size, fileCount } = await uploadFolder(req, path));
    } else {
      const stream = source ? createReadStream(source.path) : req.iterator({ destroyOnReturn: false });
      checkSize(source ? lstatSync(source.path).size : Number(req.headers["content-length"]));
      await writeAttachmentFile(path, async function* () {
        for await (const chunk of stream) {
          size += chunk.length;
          checkSize(size);
          yield chunk;
        }
      });
      if (source && size <= 1024 * 1024 && !mimeType.startsWith("image/") && /^(?:text\/|application\/(?:octet-stream|(?:[\w.+-]+\+)?(?:json|xml)|javascript|yaml|toml))/.test(mimeType)) {
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)); } catch {}
        if (text !== undefined && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
          rmSync(path);
          return { id, name, mimeType: "text/plain", size, kind: "text", path: null, text };
        }
      }
    }
    return { id, name, mimeType, size, path, kind, ...(fileCount === undefined ? {} : { fileCount }) };
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  } finally {
    if (source?.temporary) rmSync(source.path, { force: true });
  }
}
