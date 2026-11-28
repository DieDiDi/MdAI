// Locate or install an ACP bridge into the plugin's data dir, once.
//   npm install --prefix <bridgeDir> <pkg>@<pinned>
// then the bridge is run as `node <entry>`: no npx at chat time (slow, needs the network).
// No node:fs here (Gecko): the check for "already installed" is a tiny `node -e`.
import type { Spawner } from "../types.ts";
import type { BridgeSpec } from "./backends.ts";
import { dirnameOf, findBinary, withPathFirst } from "./env.ts";

export interface BridgeLocation {
  /** The bridge's JS entry (its package.json `bin`), absolute. */
  entry: string;
  version: string;
}

type BridgeInspection =
  | { status: "ready"; location: BridgeLocation }
  | { status: "missing" }
  | { status: "version_mismatch"; version: string }
  | { status: "unlaunchable"; reason: string };

const INSPECT_SCRIPT = `
const fs = require("node:fs"), path = require("node:path");
const [bridgeDir, pkg, version] = process.argv.slice(1);
function inspect() {
  const dir = path.join(bridgeDir, "node_modules", pkg);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && !fs.existsSync(dir)) return { status: "missing" };
    throw error;
  }
  if (typeof manifest.version !== "string") throw new Error("Missing package version");
  if (manifest.version !== version) return { status: "version_mismatch", version: manifest.version };
  const bin = typeof manifest.bin === "string" ? manifest.bin :
    manifest.bin?.[pkg.split("/").pop()] ?? Object.values(manifest.bin ?? {})[0];
  if (typeof bin !== "string" || !bin) throw new Error("Missing package entry point");
  const entry = path.resolve(dir, bin);
  const relative = path.relative(dir, entry);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Package entry point is outside the package directory");
  }
  if (!fs.statSync(entry).isFile()) throw new Error("Package entry point is not a file");
  return { status: "ready", location: { version, entry } };
}
try { console.log(JSON.stringify(inspect())); }
catch (error) { console.log(JSON.stringify({ status: "unlaunchable", reason: error.message })); }
`;

/** Inspect the pinned private installation without running the bridge itself. */
export async function inspectBridge(spawner: Spawner, env: Record<string, string>, node: string, bridgeDir: string, spec: BridgeSpec): Promise<BridgeInspection> {
  const result = await spawner.run(node, ["-e", INSPECT_SCRIPT, bridgeDir, spec.pkg, spec.version], { env, timeoutMs: 15_000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not inspect the bridge installation with Node.js.");
  return JSON.parse(result.stdout.trim()) as BridgeInspection;
}

/** The installed entry for the pinned bridge, or null if it needs installation. */
export async function locateBridge(spawner: Spawner, env: Record<string, string>, node: string, bridgeDir: string, spec: BridgeSpec): Promise<BridgeLocation | null> {
  const result = await inspectBridge(spawner, env, node, bridgeDir, spec);
  return result.status === "ready" ? result.location : null;
}

const LOCATE_CODEX_SCRIPT =
  'const fs=require("fs"),path=require("path"),{createRequire}=require("module");' +
  'try{const p=createRequire(process.argv[1]).resolve("@openai/codex/package.json");' +
  'const pkg=JSON.parse(fs.readFileSync(p,"utf8"));' +
  'const bin=typeof pkg.bin==="string"?pkg.bin:pkg.bin.codex;' +
  'const entry=path.resolve(path.dirname(p),bin);fs.accessSync(entry);' +
  'console.log(JSON.stringify({codex:entry,version:pkg.version||""}))}catch(e){}';

/** The Codex bundled with the installed bridge: its launcher (run it with node, not a platform shim) and version. */
export async function locateBundledCodex(spawner: Spawner, env: Record<string, string>, node: string, bridge: BridgeLocation): Promise<{ entry: string; version: string } | null> {
  try {
    const r = await spawner.run(node, ["-e", LOCATE_CODEX_SCRIPT, bridge.entry], { env, timeoutMs: 15_000 });
    const line = r.stdout.trim().split("\n").pop();
    if (r.code !== 0 || !line) return null;
    const found: unknown = JSON.parse(line);
    if (!found || typeof found !== "object") return null;
    const { codex: entry, version } = found as { codex?: unknown; version?: unknown };
    return typeof entry === "string" ? { entry, version: typeof version === "string" ? version : "" } : null;
  } catch {
    return null;
  }
}

const semver = (v: string): number[] | null => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** a >= b, comparing major.minor.patch. */
export function atLeast(a: string, b: string): boolean {
  const x = semver(a), y = semver(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return true;
}

/**
 * The user's own Codex, when chats should run it instead of the bridge's bundled one: when it is at least as new
 * (#811: a config.toml written for a newer Codex fails to load in the older bundled one, as "failed to load
 * workspace requirements"). codex-acp runs it through CODEX_PATH. An older or unversioned Codex, or on Windows
 * anything but an .exe (CODEX_PATH is launched directly, so npm's .cmd shim would not start), keeps the bundled one.
 */
export async function systemCodexForChats(spawner: Spawner, env: Record<string, string>, cli: string | null, bundled: { version: string } | null): Promise<string | null> {
  if (!cli || !bundled?.version || (spawner.windows && !/\.exe$/i.test(cli))) return null;
  try {
    const r = await spawner.run(cli, ["--version"], { env, timeoutMs: 15_000 });
    return r.code === 0 && atLeast(r.stdout, bundled.version) ? cli : null;
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<BridgeLocation>>();

interface EnsureBridgeOpts {
  spawner: Spawner;
  /** The login-shell environment (Spawner.baseEnv()). */
  env: Record<string, string>;
  node: string;
  bridgeDir: string;
  spec: BridgeSpec;
  resolveNpm?: (env: Record<string, string>) => { command: string; args: string[] } | null;
  ignoreScripts?: boolean;
  onProgress?: (message: string) => void;
}

/** Make sure the pinned bridge is installed; a no-op (one `node -e`) when it is. Concurrent callers share one install. */
export function ensureBridge(opts: EnsureBridgeOpts): Promise<BridgeLocation> {
  const key = `${opts.bridgeDir}\u0000${opts.spec.pkg}@${opts.spec.version}`;
  let p = inflight.get(key);
  if (!p) {
    p = install(opts).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

async function install(opts: EnsureBridgeOpts): Promise<BridgeLocation> {
  const { spawner, node, bridgeDir, spec } = opts;
  const env = withPathFirst(opts.env, dirnameOf(node));
  const have = await locateBridge(spawner, env, node, bridgeDir, spec);
  if (have) return have;

  const npm = opts.resolveNpm?.(opts.env);
  const command = opts.resolveNpm ? npm?.command : await findBinary(spawner, env, "npm");
  if (!command) throw new Error(`npm was not found on your PATH, so ${spec.label}'s bridge (${spec.pkg}) cannot be installed. Install Node.js (it includes npm).`);

  opts.onProgress?.(`Installing ${spec.pkg}@${spec.version}…`);
  const r = await spawner.run(command, [
    ...(npm?.args ?? []), "install", "--prefix", bridgeDir, `${spec.pkg}@${spec.version}`,
    "--save-exact", "--no-audit", "--no-fund", "--loglevel=error", ...(opts.ignoreScripts ? ["--ignore-scripts"] : []),
  ], {
    env,
    timeoutMs: 600_000,
  });
  if (r.code !== 0) {
    const tail = (r.stderr || r.stdout).trim().split("\n").slice(-6).join("\n");
    throw new Error(`npm could not install ${spec.pkg}@${spec.version} (exit ${r.code}).${tail ? "\n" + tail : ""}`);
  }
  const done = await locateBridge(spawner, env, node, bridgeDir, spec);
  if (!done) throw new Error(`${spec.pkg}@${spec.version} installed, but its entry point was not found in ${bridgeDir}`);
  return done;
}
