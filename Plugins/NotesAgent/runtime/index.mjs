// SPDX-License-Identifier: AGPL-3.0-or-later
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { AcpClient } from "../vendor/zotero-agent/src/agent/acp.ts";
import { BACKENDS, BACKEND_IDS, backendOf, findCli, isNative } from "../vendor/zotero-agent/src/agent/backends.ts";
import { locateBridge } from "../vendor/zotero-agent/src/agent/bridges.ts";
import { bridgeEnv, findBinary, stripApiKeys } from "../vendor/zotero-agent/src/agent/env.ts";
import { AcpAgentSession } from "../vendor/zotero-agent/src/agent/session.ts";
import { readCustomAgent } from "../vendor/zotero-agent/src/custom-agent.ts";
import { t } from "../vendor/zotero-agent/src/i18n.ts";
import { createNodeSpawner } from "./node-spawner.mjs";

const bridges = {
  codex: { command: "codex-acp", setting: "NOTES_AGENT_CODEX_ACP", mode: "read-only" },
  "claude-code": { command: "claude-agent-acp", setting: "NOTES_AGENT_CLAUDE_ACP", mode: "plan" },
  pi: { command: "pi-acp", setting: "NOTES_AGENT_PI_ACP" },
  opencode: { mode: "plan" },
};

function inheritedEnvironment(source) {
  const env = Object.fromEntries(Object.entries(source).filter(([, value]) => typeof value === "string"));
  const directories = [
    ...(env.PATH ?? "").split(delimiter).filter(isAbsolute),
    dirname(process.execPath), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin",
  ];
  env.PATH = [...new Set(directories)].join(delimiter);
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function executableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function findExecutable(spawner, env, command) {
  if (!isAbsolute(command)) return findBinary(spawner, env, command);
  return executableFile(command) ? command : null;
}

// Based on PMaster's Codex environment. It reads configuration using the CLI without changing it.
async function configureCodex(spawner, cli, env, cwd) {
  const result = await spawner.run(cli, ["mcp", "list", "--json"], { env, cwd, timeoutMs: 8_000 });
  let configured;
  try {
    if (result.code !== 0) throw new Error();
    configured = JSON.parse(result.stdout);
    if (!Array.isArray(configured) || configured.some((entry) => typeof entry?.name !== "string")) throw new Error();
  } catch {
    throw new Error("无法确认 Codex 的 MCP 配置。请检查 codex mcp list --json。");
  }
  env.CODEX_PATH = cli;
  env.CODEX_CONFIG = JSON.stringify({
    sandbox_mode: "read-only",
    approval_policy: "never",
    web_search: "disabled",
    features: { shell_tool: false, unified_exec: false, apply_patch_freeform: false },
    mcp_servers: Object.fromEntries(configured.map(({ name, transport }) => [name, {
      enabled: false,
      ...(transport?.type === "stdio" ? { command: "/usr/bin/false" } : { url: "http://127.0.0.1:1" }),
    }])),
  });
}

function configurePi(cli, env, directory, ephemeral) {
  const script = join(directory, ephemeral ? "pi-probe.sh" : "pi-chat.sh");
  const command = [cli, "--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates",
    "--no-context-files", ...(ephemeral ? ["--no-session"] : [])]
    .map((value) => "'" + value.replaceAll("'", "'\\''") + "'").join(" ");
  writeFileSync(script, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 });
  env.PI_ACP_PI_COMMAND = script;
}

function configureOpenCode(env, directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  delete env.OPENCODE_CONFIG;
  env.XDG_CONFIG_HOME = directory;
  env.OPENCODE_CONFIG_DIR = directory;
  env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
  env.OPENCODE_DISABLE_CLAUDE_CODE = "1";
  env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    permission: { "*": "deny" },
    agent: { build: { permission: { "*": "deny" } }, plan: { permission: { "*": "deny" } } },
  });
}

/**
 * Zotero Agent's AgentRuntime interface, hosted by the new plugin's Node process.
 * CLI discovery uses the launching process's PATH and optionally this plugin's own installed bridges.
 */
export function createNotesRuntime({ dataDir, env: source = process.env, customAgent }) {
  const directory = resolve(dataDir);
  const workspace = join(directory, "workspace");
  const privateBridges = join(directory, "bridges");
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const env = inheritedEnvironment(source);
  const spawner = createNodeSpawner(env);
  const clients = new Set();
  const catalogs = new Map();
  let stopping = false;
  let shuttingDown;

  async function backend(id) {
    if (!Object.hasOwn(BACKENDS, id)) throw new Error("未知 Agent。");
    const spec = BACKENDS[id];
    const builtin = bridges[id];
    const cli = await findCli(spawner, env, spec);
    if (!cli) throw new Error(`找不到 ${spec.cli.name}。请确认终端 PATH。`);
    if (isNative(spec)) return { spec, cli, command: cli, args: spec.acpArgs };
    const configured = env[builtin.setting];
    const executable = await findExecutable(spawner, env, configured || builtin.command);
    if (executable) return { spec, cli, command: executable, args: [] };
    if (!configured) {
      const installed = await locateBridge(spawner, env, process.execPath, privateBridges, spec).catch(() => null);
      if (installed) return { spec, cli, command: process.execPath, args: [installed.entry] };
    }
    throw new Error(`找不到 ${builtin.command}。请确认终端 PATH 或设置 ${builtin.setting}。`);
  }

  async function customBackend() {
    const config = readCustomAgent(await customAgent?.());
    const customEnv = bridgeEnv({ ...env, ...config.env });
    // Look up the configured executable without starting a shell with the custom environment.
    const paths = config.command.includes("/") ? [] : customEnv.PATH.split(delimiter).filter(isAbsolute);
    const search = isAbsolute(config.command) ? [config.command] : paths.map((dir) => join(dir, config.command));
    const command = search.find(executableFile);
    if (!command) throw new Error(t("agent.custom.notFound"));
    return { spec: backendOf("custom"), command, args: config.args, label: config.label, customEnv };
  }

  async function start(opts, catalogWorkspace) {
    if (stopping) throw new Error("Agent 已关闭。");
    const custom = opts.backend === "custom";
    if (custom && opts.locked) throw new Error(t("agent.custom.noTranslate"));
    if (custom && opts.resumeSessionId) throw new Error(t("agent.custom.noResume"));
    const { spec, cli, command, args, customEnv } = await (custom ? customBackend() : backend(opts.backend));
    const sourceEnv = opts.auth === "subscription" ? stripApiKeys(env, spec.apiKeyVars) : env;
    const apiKeys = opts.auth === "api-key"
      ? Object.fromEntries(spec.apiKeyVars.filter((key) => typeof opts.env?.[key] === "string")
        .map((key) => [key, opts.env[key]]))
      : {};
    const childEnv = customEnv ?? bridgeEnv(sourceEnv, {
      claudeExecutable: opts.backend === "claude-code" ? cli : null, node: process.execPath, extra: apiKeys,
    });
    const cwd = catalogWorkspace ?? (opts.ephemeral ? join(directory, "probe") : workspace);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    if (opts.backend === "codex") await configureCodex(spawner, cli, childEnv, cwd);
    if (opts.backend === "pi") configurePi(cli, childEnv, directory, opts.ephemeral);
    if (opts.backend === "opencode") configureOpenCode(childEnv, join(directory, "opencode"));
    if (stopping) throw new Error("Agent 已关闭。");

    const client = await AcpClient.spawn({ spawner, command, args, cwd, env: childEnv, initTimeoutMs: 45_000 });
    clients.add(client);
    try {
      if (stopping) throw new Error("Agent 已关闭。");
      const { editorMcp, approveEditorTool, ...sessionOptions } = opts;
      const canAddEditor = !!editorMcp && (custom || opts.backend === "codex" || opts.backend === "claude-code");
      let mode = custom ? opts.mode : bridges[opts.backend].mode;
      if (canAddEditor && opts.backend === "claude-code") mode = "default";
      const session = await AcpAgentSession.open(client, spec, {
        ...sessionOptions, cwd, locked: !custom, mode,
        ...(canAddEditor ? { editorMcp, approveEditorTool } : {}),
      });
      if (stopping) throw new Error("Agent 已关闭。");

      if (!custom) {
        const modes = session.modes.bind(session);
        const setMode = session.setMode.bind(session);
        session.modes = () => modes().filter((option) => option.id === mode);
        session.setMode = async (id) => {
          if (id !== mode) throw new Error("笔记问答只支持只读模式。");
          await setMode(id);
        };
      }

      const respondPermission = session.respondPermission.bind(session);
      session.respondPermission = (id) => respondPermission(id, null);
      const unsubscribe = session.on((event) => {
        if (event.t === "permission" && !event.resolved) {
          queueMicrotask(() => respondPermission(event.id, null));
        }
      });
      const close = session.close.bind(session);
      session.close = async () => {
        unsubscribe();
        try { await close(); }
        finally { clients.delete(client); }
      };
      return session;
    } catch (error) {
      await client.close();
      clients.delete(client);
      throw error;
    }
  }

  async function readCatalog(backendId) {
    const scratch = backendId === "custom" ? mkdtempSync(join(directory, "custom-probe-")) : undefined;
    try {
      const session = await start({ backend: backendId, brief: "", ephemeral: true }, scratch);
      try {
        return {
          models: session.models(), modes: session.modes(), efforts: session.efforts(),
          model: session.currentModel(), mode: session.currentMode(), effort: session.currentEffort(),
        };
      } finally {
        await session.close();
      }
    } finally {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }

  return {
    workspace,
    start,
    async detect() {
      const builtin = BACKEND_IDS.map(async (id) => {
        const { label } = BACKENDS[id];
        try {
          await backend(id);
          return { id, label, available: true };
        } catch (error) {
          return { id, label, available: false, reason: error.message };
        }
      });
      const custom = customBackend().then(
        ({ label }) => ({ id: "custom", label: label || t("agent.custom.label"), available: true }),
        (error) => ({ id: "custom", label: t("agent.custom.label"), available: false, reason: error.message }),
      );
      return Promise.all([...builtin, custom]);
    },
    catalog(id) {
      if (id === "custom") return readCatalog(id);
      if (!catalogs.has(id)) {
        const pending = readCatalog(id);
        catalogs.set(id, pending);
        void pending.catch(() => catalogs.delete(id));
      }
      return catalogs.get(id);
    },
    close() {
      stopping = true;
      shuttingDown ??= Promise.allSettled([...clients].map((client) => client.close())).then(() => { clients.clear(); });
      return shuttingDown;
    },
  };
}
