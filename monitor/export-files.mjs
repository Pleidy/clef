import { execFile } from "node:child_process";
import { chmod, link, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
export const exportDirectory = () => join(homedir(), "Downloads");

export async function saveExport({ path, replace }, build) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw new Error("请输入文件的绝对保存路径");
  const scratch = await mkdtemp(join(dirname(path), ".clef-export-"));
  try {
    const contents = join(scratch, "contents"), output = join(scratch, "export");
    await mkdir(contents);
    await build(contents, output);
    await chmod(output, 0o600);
    if (replace === true) await rename(output, path);
    else await link(output, path);
    return { name: basename(path), path };
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("文件已存在，请选择其他文件名");
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function zipExport(contents, output) {
  // Info-ZIP appends .zip to names without it.
  const archive = `${output}.zip`;
  await runFile("/usr/bin/zip", ["-q", "-r", archive, "."], { cwd: contents });
  await rename(archive, output);
}

export const revealExport = (path) => runFile("/usr/bin/open", ["-R", path]);
