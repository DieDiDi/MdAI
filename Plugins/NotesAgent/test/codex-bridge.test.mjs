import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { createNotesRuntime } from "../runtime/index.mjs";
import { BACKENDS } from "../vendor/zotero-agent/src/agent/backends.ts";

async function writeCommand(bin, name, code) {
  const script = join(bin, `${name}.cjs`);
  await writeFile(script, code);
  const lines = name === "npm" ? [
    String.raw`SET "NODE_EXE=%~dp0\node.exe"`,
    String.raw`SET "NPM_CLI_JS=%~dp0\npm.cjs"`,
    '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
  ] : [`node "%dp0%\\${name}.cjs" %*`];
  await writeFile(join(bin, `${name}.cmd`), lines.join("\r\n"));
}

test("Codex reports private bridge states, installs the pinned package once, and refreshes its catalog on Windows", {
  skip: process.platform !== "win32", timeout: 35_000,
}, async (t) => {
  const scratch = realpathSync.native(await mkdtemp(join(tmpdir(), "notes-codex-bridge-")));
  const bin = join(scratch, "Agent tools & 测试");
  const dataDir = join(scratch, "Notes Agent & 笔记");
  const bridges = join(dataDir, "bridges");
  const { pkg, version } = BACKENDS.codex;
  const packageDirectory = join(bridges, "node_modules", pkg);
  const manifest = join(packageDirectory, "package.json");
  const bridgeEntry = join(packageDirectory, "bridge.cjs");
  const env = { ...process.env, APPDATA: scratch, PATH: [bin, dirname(process.execPath)].join(delimiter) };
  delete env.NOTES_AGENT_CODEX_ACP;
  await mkdir(bin);
  const runtime = createNotesRuntime({ dataDir, env });
  const invalidOverride = createNotesRuntime({ dataDir, env: { ...env, NOTES_AGENT_CODEX_ACP: join(bin, "invalid.exe") } });
  t.after(async () => {
    await Promise.all([runtime.close(), invalidOverride.close()]);
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  });
  await writeCommand(bin, "codex", `
    if (process.argv.slice(2).join(' ') !== 'mcp list --json') process.exit(2);
    console.log('[]');
  `);
  await writeCommand(bin, "npm", `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const [command, prefixArg, prefix, packageSpec, ...options] = process.argv.slice(2);
    assert.equal(command, 'install');
    assert.equal(prefixArg, '--prefix');
    assert.equal(prefix, ${JSON.stringify(bridges)});
    assert.equal(packageSpec, ${JSON.stringify(`${pkg}@${version}`)});
    assert.ok(options.includes('--save-exact'));
    assert.ok(options.includes('--ignore-scripts'));
    const directory = path.join(prefix, 'node_modules', ${JSON.stringify(pkg)});
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(path.join(prefix, 'npm-calls.txt'), 'install\\n');
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      version: ${JSON.stringify(version)}, bin: { 'codex-acp': 'bridge.cjs' },
    }));
    fs.writeFileSync(path.join(directory, 'bridge.cjs'), 'process.exit(7);');
  `);

  const codex = async (host = runtime) => (await host.detect()).find(({ id }) => id === "codex");
  const missing = await codex();
  assert.equal(missing.available, false);
  assert.equal(missing.code, "bridge_missing");
  assert.match(missing.reason, /@agentclientprotocol\/codex-acp@/);
  assert.deepEqual(missing.bridge, { packageName: pkg, version, directory: bridges, canInstall: true });
  await assert.rejects(access(bridges), { code: "ENOENT" });

  const override = await codex(invalidOverride);
  assert.equal(override.code, "bridge_unlaunchable");
  assert.equal(override.bridge.canInstall, false);
  assert.match(override.reason, /NOTES_AGENT_CODEX_ACP/);
  await mkdir(packageDirectory, { recursive: true });
  await writeFile(manifest, JSON.stringify({ version }));
  assert.equal((await codex()).code, "bridge_unlaunchable");
  await writeFile(manifest, JSON.stringify({ version: "0.0.1" }));
  const outdated = await codex();
  assert.equal(outdated.code, "bridge_version_mismatch");
  assert.equal(outdated.bridge.installedVersion, "0.0.1");

  const install = runtime.installBridge("codex");
  await Promise.all([install, runtime.installBridge("codex")]);
  assert.equal(await readFile(join(bridges, "npm-calls.txt"), "utf8"), "install\n");
  assert.equal((await codex()).available, true);
  await assert.rejects(runtime.catalog("codex"), {
    code: "bridge_unlaunchable", message: /无法启动 Codex ACP 桥接/,
  });

  await writeFile(bridgeEntry, `
    const { createInterface } = require('node:readline');
    let requests = 0;
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize' && ++requests > 1) process.exit(2);
      const result = method === 'initialize' ? { protocolVersion: 1 } : {
        sessionId: 'test', models: { currentModelId: 'test-model', availableModels: [{ modelId: 'test-model', name: 'Test model' }] },
      };
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  `);
  const catalog = await runtime.catalog("codex");
  assert.ok(catalog.models.some(({ id }) => id === "test-model"));
});
