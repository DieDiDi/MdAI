// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { AcpClient } from "../vendor/zotero-agent/src/agent/acp.ts";
import { BACKENDS, BACKEND_IDS, backendOf, findCli, isNative } from "../vendor/zotero-agent/src/agent/backends.ts";
import { ensureBridge, inspectBridge, locateBridge } from "../vendor/zotero-agent/src/agent/bridges.ts";
import { bridgeEnv, findBinary, stripApiKeys } from "../vendor/zotero-agent/src/agent/env.ts";
import { AcpAgentSession } from "../vendor/zotero-agent/src/agent/session.ts";
import { readCustomAgent } from "../vendor/zotero-agent/src/custom-agent.ts";
import { t } from "../vendor/zotero-agent/src/i18n.ts";
import { createNodeSpawner } from "./node-spawner.mjs";
import { executableFile, systemExecutable, windows, windowsCodexExecutable, windowsCommandPresent, windowsDirectories, windowsLaunch } from "./windows-launch.mjs";

const bridges = {
  codex: { command: "codex-acp", setting: "NOTES_AGENT_CODEX_ACP", mode: "read-only" },
  "claude-code": { command: "claude-agent-acp", setting: "NOTES_AGENT_CLAUDE_ACP", mode: "plan" },
  pi: { command: "pi-acp", setting: "NOTES_AGENT_PI_ACP" },
  opencode: { mode: "plan" },
};

function stringEnvironment(source) {
  return Object.fromEntries(Object.entries(source)
    .filter(([, value]) => typeof value === "string")
    .map(([name, value]) => [windows ? name.toUpperCase() : name, value]));
}

function inheritedEnvironment(source) {
  const env = stringEnvironment(source);
  const inherited = windows ? windowsDirectories(env.PATH) : (env.PATH ?? "").split(delimiter).filter(isAbsolute);
  const dirsForPlatform = windows ? [env.APPDATA && join(env.APPDATA, "npm")] :
    ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  const directories = [...inherited, dirname(process.execPath), join(homedir(), ".local", "bin"), ...dirsForPlatform]
    .filter(Boolean);
  env.PATH = [...new Set(directories)].join(delimiter);
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function directLaunch(command) {
  return command && { command, args: [], native: command };
}

function dependencyError(code, message, bridge, cause) {
  return Object.assign(new Error(message, { cause }), { code, bridge });
}

async function findExecutable(spawner, env, command) {
  if (windows) return windowsLaunch(command, env);
  if (!isAbsolute(command)) return directLaunch(await findBinary(spawner, env, command));
  return executableFile(command) ? directLaunch(command) : null;
}

// Based on PMaster's Codex environment. It reads configuration using the CLI without changing it.
async function configureCodex(spawner, cli, env, cwd) {
  const result = await spawner.run(cli.command, [...cli.args, "mcp", "list", "--json"], { env, cwd, timeoutMs: 8_000 });
  let configured;
  try {
    if (result.code !== 0) throw new Error();
    configured = JSON.parse(result.stdout);
    if (!Array.isArray(configured) || configured.some((entry) => typeof entry?.name !== "string")) throw new Error();
  } catch {
    throw new Error("无法确认 Codex 的 MCP 配置。请检查 codex mcp list --json。");
  }
  const native = windows ? windowsCodexExecutable(cli) : cli.native;
  delete env.CODEX_PATH;
  if (native) env.CODEX_PATH = native;
  env.CODEX_CONFIG = JSON.stringify({
    sandbox_mode: "read-only",
    approval_policy: "never",
    web_search: "disabled",
    features: { shell_tool: false, unified_exec: false, apply_patch_freeform: false },
    mcp_servers: Object.fromEntries(configured.map(({ name, transport }) => [name, {
      enabled: false,
      ...(transport?.type === "stdio" ? { command: windows ? systemExecutable("where", env) : "/usr/bin/false" } : { url: "http://127.0.0.1:1" }),
    }])),
  });
}

function configurePi(cli, env, directory, ephemeral) {
  const flags = ["--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates",
    "--no-context-files", ...(ephemeral ? ["--no-session"] : [])];
  if (windows) {
    const wrapper = ephemeral ? "pi-probe.cmd" : "pi-chat.cmd";
    const options = flags.join(" ");
    // The adapter owns the RPC flags it passes through %*. Paths stay in the environment.
    writeFileSync(join(directory, wrapper), [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      "if not defined MDAI_PI_ENTRY goto native",
      `"%MDAI_PI_CLI%" "%MDAI_PI_ENTRY%" ${options} %*`,
      "exit /b %ERRORLEVEL%",
      ":native",
      `"%MDAI_PI_CLI%" ${options} %*`,
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n"), { mode: 0o700 });
    env.PATH = [directory, env.PATH].join(delimiter);
    env.PI_ACP_PI_COMMAND = wrapper;
    env.MDAI_PI_CLI = cli.command;
    env.MDAI_PI_ENTRY = cli.args[0] ?? "";
    return;
  }
  const script = join(directory, ephemeral ? "pi-probe.sh" : "pi-chat.sh");
  const command = [cli.command, ...cli.args, ...flags]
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
  // The panel can itself be hosted by Electron's Node mode, but npm wrappers
  // need an ordinary Node executable in their child environment.
  const node = process.versions.electron
    ? (windows ? windowsLaunch("node.exe", env)?.native : null)
    : process.execPath;
  const nodeExecutable = async () => node ?? (await findExecutable(spawner, env, "node"))?.native;
  const clients = new Set();
  const catalogs = new Map();
  let stopping = false;
  let shuttingDown;

  const codexSpec = BACKENDS.codex;
  const codexPackage = `${codexSpec.pkg}@${codexSpec.version}`;
  const codexSetting = bridges.codex.setting;
  const codexBridgeInfo = (canInstall) => ({
    packageName: codexSpec.pkg, version: codexSpec.version, directory: privateBridges, canInstall,
  });

  async function requireCodexNode() {
    const node = await nodeExecutable();
    if (!node) throw dependencyError("node_missing", `找不到 Node.js。请安装 Node.js 及 npm 以使用 ${codexPackage}。`, codexBridgeInfo(false));
    return node;
  }

  function codexBridgeFailure(cause) {
    return dependencyError("bridge_unlaunchable", `无法启动 Codex ACP 桥接（${codexPackage}）。${cause.message}`,
      codexBridgeInfo(false), cause);
  }

  async function resolveCodexBridge(configured) {
    if (configured) {
      throw codexBridgeFailure(new Error(`请检查 ${codexSetting} 指向的可执行文件或 npm 启动器。`));
    }
    const node = await requireCodexNode();
    let installed;
    try { installed = await inspectBridge(spawner, env, node, privateBridges, codexSpec); }
    catch (error) { throw codexBridgeFailure(error); }
    if (installed.status === "ready") return { command: node, args: [installed.location.entry] };
    if (installed.status === "version_mismatch") {
      throw dependencyError("bridge_version_mismatch", `Codex ACP 桥接版本不匹配。插件目录中已安装 ${installed.version}，需要 ${codexPackage}。`,
        { ...codexBridgeInfo(true), installedVersion: installed.version });
    }
    if (installed.status === "unlaunchable") throw codexBridgeFailure(new Error(installed.reason));
    if (windows && windowsCommandPresent(bridges.codex.command, env)) {
      throw dependencyError("bridge_unlaunchable", `无法运行 PATH 中的 Codex ACP 启动器。可以改为在插件目录中安装 ${codexPackage}。`,
        codexBridgeInfo(true));
    }
    throw dependencyError("bridge_missing", `缺少 Codex ACP 桥接。需要 ${codexPackage}，可以安装到插件目录。`, codexBridgeInfo(true));
  }

  async function requireCli(spec) {
    const cli = windows ? windowsLaunch(spec.cli.name, env) : directLaunch(await findCli(spawner, env, spec));
    if (cli) return cli;
    if (spec.id === "codex") {
      throw dependencyError("cli_missing", "找不到 Codex CLI（codex）。请安装后确认 codex --version 可以运行。");
    }
    throw new Error(`找不到 ${spec.cli.name}。请确认终端 PATH。`);
  }

  async function backend(id) {
    if (!Object.hasOwn(BACKENDS, id)) throw new Error("未知 Agent。");
    const spec = BACKENDS[id];
    const builtin = bridges[id];
    const cli = await requireCli(spec);
    if (isNative(spec)) return { spec, cli, command: cli.command, args: [...cli.args, ...spec.acpArgs] };
    const configured = env[builtin.setting];
    const executable = await findExecutable(spawner, env, configured || builtin.command);
    if (executable) return { spec, cli, command: executable.command, args: executable.args };
    if (id === "codex") return { spec, cli, ...await resolveCodexBridge(configured) };
    if (!configured) {
      const node = await nodeExecutable();
      if (node) {
        const installed = await locateBridge(spawner, env, node, privateBridges, spec).catch(() => null);
        if (installed) return { spec, cli, command: node, args: [installed.entry] };
      }
    }
    throw new Error(`找不到 ${builtin.command}。请确认终端 PATH 或设置 ${builtin.setting}。`);
  }

  async function customBackend() {
    const config = readCustomAgent(await customAgent?.());
    const customEnv = bridgeEnv({ ...env, ...stringEnvironment(config.env) });
    if (windows) {
      const launch = windowsLaunch(config.command, customEnv);
      if (!launch) throw new Error(t("agent.custom.notFound"));
      return { spec: backendOf("custom"), command: launch.command, args: [...launch.args, ...config.args], label: config.label, customEnv };
    }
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
      claudeExecutable: opts.backend === "claude-code" ? cli.native : null, node: await nodeExecutable(), extra: apiKeys,
    });
    if (windows && opts.backend === "claude-code" && childEnv.CLAUDE_CODE_EXECUTABLE) {
      const executable = windowsLaunch(childEnv.CLAUDE_CODE_EXECUTABLE, childEnv)?.native;
      if (executable) childEnv.CLAUDE_CODE_EXECUTABLE = executable;
      else delete childEnv.CLAUDE_CODE_EXECUTABLE;
    }
    const cwd = catalogWorkspace ?? (opts.ephemeral ? join(directory, "probe") : workspace);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    if (opts.backend === "codex") await configureCodex(spawner, cli, childEnv, cwd);
    if (opts.backend === "pi") configurePi(cli, childEnv, directory, opts.ephemeral);
    if (opts.backend === "opencode") configureOpenCode(childEnv, join(directory, "opencode"));
    if (stopping) throw new Error("Agent 已关闭。");

    let client;
    try { client = await AcpClient.spawn({ spawner, command, args, cwd, env: childEnv, initTimeoutMs: 45_000 }); }
    catch (error) { throw opts.backend === "codex" ? codexBridgeFailure(error) : error; }
    clients.add(client);
    try {
      if (stopping) throw new Error("Agent 已关闭。");
      let initialized;
      if (opts.backend === "codex") {
        try { initialized = await client.initialize(); }
        catch (error) {
          const stderr = client.stderrTail();
          throw codexBridgeFailure(new Error([error.message, stderr].filter(Boolean).join("\n"), { cause: error }));
        }
        if (stopping) throw new Error("Agent 已关闭。");
      }
      const { editorMcp, approveEditorTool, ...sessionOptions } = opts;
      const canAddEditor = !!editorMcp && (custom || opts.backend === "codex" || opts.backend === "claude-code");
      let mode = custom ? opts.mode : bridges[opts.backend].mode;
      if (canAddEditor && opts.backend === "claude-code") mode = "default";
      const session = await AcpAgentSession.open(client, spec, {
        ...sessionOptions, cwd, locked: !custom, mode,
        ...(canAddEditor ? { editorMcp, approveEditorTool } : {}),
      }, initialized);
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
      if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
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
          return {
            id, label, available: false, reason: error.message,
            ...(error.code && id === "codex" ? { code: error.code } : {}),
            ...(error.bridge ? { bridge: error.bridge } : {}),
          };
        }
      });
      const custom = customBackend().then(
        ({ label }) => ({ id: "custom", label: label || t("agent.custom.label"), available: true }),
        (error) => ({ id: "custom", label: t("agent.custom.label"), available: false, reason: error.message }),
      );
      return Promise.all([...builtin, custom]);
    },
    async installBridge(id) {
      if (stopping) throw new Error("Agent 已关闭。");
      if (id !== "codex") throw new Error("此 Agent 不支持安装 ACP 桥接。");
      await requireCli(codexSpec);
      if (env[codexSetting]) {
        throw new Error(`请先移除 ${codexSetting}，才能使用插件目录中的 Codex ACP 桥接。`);
      }
      const node = await requireCodexNode();
      try {
        await ensureBridge({
          spawner, env, node, bridgeDir: privateBridges, spec: codexSpec,
          ignoreScripts: true,
          ...(windows ? { resolveNpm: (environment) => windowsLaunch("npm", environment) } : {}),
        });
      } catch (error) {
        throw dependencyError("bridge_install_failed", `无法安装 ${codexPackage}。${error.message}`, codexBridgeInfo(true), error);
      }
      catalogs.delete(id);
    },
    catalog(id) {
      if (id === "custom") return readCatalog(id);
      if (!catalogs.has(id)) {
        const pending = readCatalog(id);
        catalogs.set(id, pending);
        void pending.catch(() => { if (catalogs.get(id) === pending) catalogs.delete(id); });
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
