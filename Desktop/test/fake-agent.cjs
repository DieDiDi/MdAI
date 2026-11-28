const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const args = process.argv.slice(2);
if (args.join(' ') === 'login status') {
  console.log('Logged in using ChatGPT (test fixture)');
} else if (args.join(' ') === 'mcp list --json') {
  console.log('[]');
} else {
  const sessionId = 'mdai-test-session';
  const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
  let editor;

  async function callEditor(name, args) {
    const response = await fetch(editor.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...Object.fromEntries(editor.headers.map(({ name, value }) => [name, value])) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    const result = JSON.parse(payload.result.content[0].text);
    assert.ok(!payload.result.isError, JSON.stringify(result));
    return result;
  }

  async function handle({ id, method, params }) {
    if (id === undefined) return;
    if (method === 'initialize') {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
    } else if (method === 'session/new') {
      editor = params.mcpServers.find(server => server.name === 'pmaster_note_editor');
      send({ id, result: { sessionId, modes: { currentModeId: 'read-only' } } });
    } else if (method === 'session/prompt') {
      const prompt = params.prompt[0].text;
      assert.ok(editor, 'The Notes Agent session did not receive its editor tool.');
      assert.match(prompt, /笔记 A\.md/);
      assert.match(prompt, /\*\*格式文本\*\*/);
      const result = await callEditor('replace_range', { text: '# Agent 修改成功\n\n**格式文本**\n\n预览定位样例\n' });
      assert.deepEqual(result, { applied: true });
      const descendant = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 90_000)'], { stdio: 'ignore', windowsHide: true });
      assert.ok(descendant.pid);
      await writeFile(join(process.env.MDAI_SMOKE_DIRECTORY, 'agent-descendant.txt'), String(descendant.pid));
      send({ method: 'session/update', params: {
        sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '测试 Agent 已修改当前笔记。' } },
      } });
      send({ id, result: { stopReason: 'end_turn' } });
    } else {
      send({ id, error: { code: -32601, message: `Unexpected fixture method ${method}` } });
    }
  }

  createInterface({ input: process.stdin }).on('line', line => {
    const frame = JSON.parse(line);
    void handle(frame).catch(error => send({ id: frame.id, error: { code: -32603, message: error.message } }));
  });
}
