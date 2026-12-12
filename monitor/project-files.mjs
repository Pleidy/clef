import { execFile } from "node:child_process";
import { lstat, opendir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gitExecutable } from "../core/git.mjs";

const git = promisify(execFile);
const cache = new Map();
const CACHE_MS = 5000;
const WALK_LIMIT = 10000;
const RESULT_LIMIT = 12;
const skippedDirectories = new Set([".git", ".clef", "node_modules"]);

async function walkFiles(cwd) {
  const paths = new Map(), directories = [""];
  let visited = 0;
  for (const parent of directories) {
    let directory;
    try { directory = await opendir(join(cwd, parent)); }
    catch (error) { if (!parent) throw error; continue; }
    for await (const entry of directory) {
      if (++visited > WALK_LIMIT) return paths;
      if (skippedDirectories.has(entry.name)) continue;
      const path = parent ? `${parent}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        paths.set(path, "folder");
        directories.push(path);
      } else if (entry.isFile() || entry.isSymbolicLink()) paths.set(path, "file");
    }
  }
  return paths;
}

async function readProjectFiles(cwd) {
  const bin = gitExecutable();
  if (!bin) return walkFiles(cwd);
  const options = { cwd, timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } };
  let entries;
  try {
    ({ stdout: entries } = await git(bin, ["ls-files", "-co", "--exclude-standard", "-z"], options));
  } catch (error) {
    if (error.stderr?.includes("not a git repository")) return walkFiles(cwd);
    throw error;
  }
  // Git's file listing omits empty directories.
  const { stdout: directories } = await git(bin, ["ls-files", "-o", "--directory", "--exclude-standard", "-z"], options);
  const paths = new Map();
  for (const entry of [...entries.split("\0"), ...directories.split("\0").filter(path => path.endsWith("/"))]) {
    if (!entry) continue;
    const path = entry.replace(/\/$/, "");
    paths.set(path, entry.endsWith("/") ? "folder" : paths.get(path) || "file");
    for (let parent = dirname(path); parent !== "." && !paths.has(parent); parent = dirname(parent)) paths.set(parent, "folder");
  }
  return paths;
}

function cachedFiles(cwd) {
  const hit = cache.get(cwd);
  if (hit && hit.expires > Date.now()) return hit.files;
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  const entry = { expires: Infinity, files: readProjectFiles(cwd) };
  cache.set(cwd, entry);
  entry.files.then(() => { entry.expires = Date.now() + CACHE_MS; }, () => {
    if (cache.get(cwd) === entry) cache.delete(cwd);
  });
  return entry.files;
}

function subsequence(value, query) {
  let cursor = 0;
  for (const char of query) {
    const found = value.indexOf(char, cursor);
    if (found < 0) return false;
    cursor = found + char.length;
  }
  return true;
}

function matchRank(path, name, query) {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (path.includes(query)) return 3;
  if (subsequence(name, query)) return 4;
  return subsequence(path, query) ? 5 : -1;
}

export async function projectFiles(cwd, query = "") {
  if (!cwd) return [];
  cwd = resolve(cwd);
  const paths = await cachedFiles(cwd), matches = [];
  const search = query.toLowerCase();
  for (const [path, kind] of paths) {
    const name = basename(path);
    const rank = search ? matchRank(path.toLowerCase(), name.toLowerCase(), search) : 0;
    if (rank >= 0) matches.push({ path, kind, name, rank });
  }
  matches.sort((a, b) => a.rank - b.rank || Number(b.kind === "folder") - Number(a.kind === "folder") || a.path.localeCompare(b.path));
  const results = [];
  for (const { path, name } of matches) {
    const absolutePath = join(cwd, path), info = await lstat(absolutePath).catch(() => null);
    if (info) results.push({ path, name, kind: info.isDirectory() ? "folder" : "file", absolutePath });
    if (results.length === RESULT_LIMIT) break;
  }
  return results;
}
