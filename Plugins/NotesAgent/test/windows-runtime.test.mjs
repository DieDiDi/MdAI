import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";
import { test } from "node:test";
import { createNotesRuntime } from "../runtime/index.mjs";
import { windowsCandidates, windowsDirectories, windowsShimTarget } from "../runtime/windows-launch.mjs";

test("Windows resolves quoted PATH entries and applies PATHEXT in order", () => {
  const directories = windowsDirectories(String.raw`"C:\Test Tools";relative;D:\bin;`);
  assert.deepEqual(directories, [String.raw`C:\Test Tools`, String.raw`D:\bin`]);
  assert.deepEqual(windowsCandidates("agent", directories, ".CMD;.EXE;.PS1"),
    directories.flatMap((folder) => ["agent.CMD", "agent.EXE"].map((name) => win32.join(folder, name))));
  assert.deepEqual(windowsCandidates(String.raw`"C:\Test Tools\agent.exe"`, directories), [String.raw`C:\Test Tools\agent.exe`]);
  assert.deepEqual(windowsCandidates(String.raw`relative\agent.exe`, directories), []);
});

test("Windows recognizes relative npm and pnpm launcher targets without interpreting shell commands", () => {
  assert.equal(windowsShimTarget(String.raw`"%dp0%\node.exe" "%dp0%\node_modules\pkg\cli.js" %*`),
    String.raw`node_modules\pkg\cli.js`);
  assert.equal(windowsShimTarget(String.raw`"%~dp0\node.exe" "%~dp0\..\agent.exe" %*`), String.raw`..\agent.exe`);
  assert.equal(windowsShimTarget(String.raw`node "%dp0%\C:\agent.js" %*`), null);
  assert.equal(windowsShimTarget(String.raw`not a Node launcher`), null);
  assert.equal(windowsShimTarget([
    String.raw`SET "NODE_EXE=%~dp0\node.exe"`,
    String.raw`SET "NPM_CLI_JS=%~dp0\node_modules\npm\bin\npm-cli.js"`,
    '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
  ].join("\r\n")), String.raw`node_modules\npm\bin\npm-cli.js`);
});

test("the NotesAgent custom runtime starts Windows npm shims with literal arguments", {
  skip: process.platform !== "win32", timeout: 15_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "notes-agent-windows-"));
  const bin = join(directory, "Agent wrappers");
  await mkdir(bin);
  await writeFile(join(bin, "mdai-fixture.cmd"), 'exit /b 32\r\nnode "%dp0%\\fixture.cjs" %*\r\n');
  await writeFile(join(bin, "fixture.cjs"), `
const { createInterface } = require('node:readline');
const send = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (method === 'session/new') send({ id, result: { sessionId: 'fixture' } });
  if (method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: process.argv[2] },
    } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
});
`);
  const env = { ...process.env, PATH: [`"${bin}"`, dirname(process.execPath), process.env.PATH].join(delimiter) };
  const runtime = createNotesRuntime({ dataDir: directory, env,
    customAgent: () => ({ command: "mdai-fixture", args: ['literal & argument "%complete%"'] }),
  });
  t.after(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  });
  assert.equal((await runtime.detect()).find((item) => item.id === "custom").available, true);
  const session = await runtime.start({ backend: "custom", brief: "Test the installed Windows runtime." });
  let reply = "";
  session.on((event) => { if (event.t === "text") reply += event.delta; });
  await session.prompt({ text: "Show the argument." });
  assert.equal(reply, 'literal & argument "%complete%"');
});
