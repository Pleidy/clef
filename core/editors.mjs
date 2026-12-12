import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { cliExecutionEnv, executableExists, resolveCliBin } from "./shell.mjs";

const editors = [
  { id: "vscode", name: "VS Code", command: "code", app: "Visual Studio Code.app", cli: "Resources/app/bin/code" },
  { id: "cursor", name: "Cursor", command: "cursor", app: "Cursor.app", cli: "Resources/app/bin/cursor" },
  { id: "zed", name: "Zed", command: "zed", app: "Zed.app", cli: "MacOS/cli" },
];
export const EDITOR_IDS = editors.map(({ id }) => id);
const runFile = promisify(execFile);

export function detectEditors({ env = cliExecutionEnv(), home = homedir(), applicationDirs = ["/Applications", join(home, "Applications")] } = {}) {
  return editors.flatMap(({ id, name, command, app, cli }) => {
    const commandPath = resolveCliBin(command, "", { env, home });
    const bin = executableExists(commandPath) && commandPath !== command ? commandPath
      : applicationDirs.map(dir => join(dir, app, "Contents", cli)).find(executableExists);
    return bin ? [{ id, name, bin }] : [];
  });
}

export function defaultEditor(installed, preference) {
  return installed.find(editor => editor.id === preference) || installed[0];
}

export function openInEditor(editor, cwd, { file, line } = {}, run = runFile) {
  const target = file ? resolve(cwd, file) : cwd;
  const position = file && Number.isInteger(line) && line > 0 ? `${target}:${line}` : "";
  const args = position ? editor.id === "zed" ? [position] : ["--goto", position] : [target];
  return run(editor.bin, args, { cwd, env: cliExecutionEnv() });
}
