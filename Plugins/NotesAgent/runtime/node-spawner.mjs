// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Zotero Agent's plugin/test/node-spawner.ts.
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { systemExecutable, windows } from "./windows-launch.mjs";

const runFile = promisify(execFile);

function signalGroup(child, signal) {
  if (child.pid === undefined) return;
  try { process.kill(-child.pid, signal); }
  catch {
    try { child.kill(signal); }
    catch { /* The child already exited. */ }
  }
}

async function stopWindowsTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    await runFile(systemExecutable("taskkill", process.env), ["/PID", String(child.pid), "/T", "/F"], {
      timeout: 3_000, windowsHide: true,
    });
  } catch {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); }
      catch { /* The process disappeared while taskkill was running. */ }
    }
  }
}

export function createNodeSpawner(env) {
  return {
    windows,
    async baseEnv() {
      return { ...env };
    },

    spawn(command, args, options) {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, { ...options, detached: !windows, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        child.once("error", reject);
        child.once("spawn", () => {
          const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
          child.stdin.on("error", () => {}); // A closed pipe must not terminate the host.
          child.stderr.setEncoding("utf8");

          let exitObserved = false;
          const exited = new Promise((onExit) => {
            child.once("exit", (code) => {
              exitObserved = true;
              if (!windows) signalGroup(child, "SIGTERM");
              const drain = setTimeout(() => onExit(code), 200);
              drain.unref();
              child.once("close", () => {
                clearTimeout(drain);
                onExit(code);
              });
            });
            child.once("error", () => onExit(null));
          });
          resolve({
            pid: child.pid,
            write(data) { child.stdin.write(data); },
            onStdoutLine(listener) { stdout.on("line", listener); },
            onStderr(listener) { child.stderr.on("data", listener); },
            exited,
            async kill() {
              if (windows) {
                if (!exitObserved) {
                  // Keep the ACP parent alive until taskkill can enumerate its descendants.
                  await stopWindowsTree(child);
                  child.stdin.end();
                  await exited;
                }
              } else if (!exitObserved) {
                child.stdin.end();
                signalGroup(child, "SIGTERM");
                const timer = setTimeout(() => signalGroup(child, "SIGKILL"), 800);
                try { await exited; }
                finally { clearTimeout(timer); }
              }
              if (!windows) signalGroup(child, "SIGKILL");
              stdout.close();
              child.stdin.destroy();
              child.stdout.destroy();
              child.stderr.destroy();
              child.unref();
            },
          });
        });
      });
    },

    run(command, args, { cwd, env: childEnv, timeoutMs }) {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          cwd, env: childEnv, detached: !windows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        const timer = timeoutMs && setTimeout(() => {
          timedOut = true;
          if (windows) {
            void stopWindowsTree(child).finally(() => {
              child.stdout.destroy();
              child.stderr.destroy();
            });
          } else {
            signalGroup(child, "SIGKILL");
          }
        }, timeoutMs);
        child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
        child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          resolve({ code: timedOut ? null : code, stdout, stderr });
        });
      });
    },
  };
}
