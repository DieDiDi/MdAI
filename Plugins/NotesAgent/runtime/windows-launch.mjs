// SPDX-License-Identifier: AGPL-3.0-or-later
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { shimTarget } from "../vendor/zotero-agent/src/agent/windows.ts";

export const windows = process.platform === "win32";

const nativeExtension = /\.(exe|com)$/i;
const batchExtension = /\.(cmd|bat)$/i;
const scriptExtension = /\.(js|mjs|cjs)$/i;

export function executableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function windowsDirectories(path = "") {
  return path.split(";").map((dir) => dir.trim().replace(/^"(.*)"$/, "$1")).filter(win32.isAbsolute);
}

export function windowsCandidates(command, directories, pathExt = ".COM;.EXE;.BAT;.CMD") {
  const name = command.replace(/^"(.*)"$/, "$1");
  const absolute = win32.isAbsolute(name);
  if (!absolute && /[\\/:]/.test(name)) return [];
  const paths = absolute ? [name] : directories.map((dir) => win32.join(dir, name));
  if (nativeExtension.test(name) || batchExtension.test(name) || scriptExtension.test(name)) return paths;
  if (win32.extname(name)) return [];
  const suffixes = pathExt.split(";").map((suffix) => suffix.trim())
    .filter((suffix) => nativeExtension.test(suffix) || batchExtension.test(suffix));
  return paths.flatMap((path) => suffixes.map((suffix) => path + suffix));
}

export function windowsShimTarget(contents) {
  // Node's own npm.cmd uses %~dp0 in a SET assignment. Preserve it for that parser.
  const entry = shimTarget(contents) ?? shimTarget(contents.replace(/%~dp0[\\/]/gi, "%dp0%\\"));
  if (!entry || win32.isAbsolute(entry) || /[:%\r\n]/.test(entry)) return null;
  return entry;
}

function nodeScript(path) {
  if (scriptExtension.test(path)) return true;
  if (win32.extname(path) || statSync(path).size > 5 * 1024 * 1024) return false;
  return /^#![^\r\n]*\bnode(?:\.exe)?(?:\s|$)/i.test(readFileSync(path, "utf8").split(/\r?\n/, 1)[0]);
}

export function windowsLaunch(command, env) {
  const directories = windowsDirectories(env.PATH);
  for (const candidate of windowsCandidates(command, directories, env.PATHEXT)) {
    if (!executableFile(candidate)) continue;
    if (nativeExtension.test(candidate)) return { command: candidate, args: [], native: candidate };
    let entry = candidate;
    try {
      if (batchExtension.test(candidate)) {
        if (statSync(candidate).size > 64 * 1024) continue;
        const target = windowsShimTarget(readFileSync(candidate, "utf8"));
        if (!target) continue;
        entry = win32.resolve(win32.dirname(candidate), target);
        if (!executableFile(entry)) continue;
        if (nativeExtension.test(entry)) return { command: entry, args: [], native: entry };
      }
      if (!nodeScript(entry)) continue;
      const node = [win32.dirname(candidate), ...directories].map((dir) => win32.join(dir, "node.exe"))
        .find(executableFile);
      if (node) return { command: node, args: [entry] };
    } catch { /* A stale launcher must not prevent the remaining PATH search. */ }
  }
  return null;
}

export function windowsCommandPresent(command, env) {
  return windowsCandidates(command, windowsDirectories(env.PATH), env.PATHEXT).some(executableFile);
}

export function windowsCodexExecutable(launch) {
  if (launch.native) return launch.native;
  const [entry] = launch.args;
  const resolve = createRequire(entry).resolve;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const vendors = [win32.resolve(win32.dirname(entry), "../vendor")];
  try {
    const pkg = resolve(`@openai/codex-win32-${arch}/package.json`);
    vendors.unshift(win32.join(win32.dirname(pkg), "vendor"));
  } catch { /* Some Codex npm versions package the binary alongside the launcher. */ }
  for (const vendor of vendors) {
    const executable = ["bin", "codex", ""].map((folder) => win32.join(vendor, triple, folder, "codex.exe"))
      .find(executableFile);
    if (executable) return executable;
  }
  return null;
}

export function systemExecutable(name, env) {
  return win32.join(env.SYSTEMROOT ?? env.SystemRoot ?? "C:\\Windows", "System32", `${name}.exe`);
}
