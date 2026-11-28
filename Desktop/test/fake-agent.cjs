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
    assert.equal(payload.result.isError, false, JSON.stringify(result));
    return result;
  }

  async function handle({ id, method, params }) {
    if (id === undefined) return;
    if (method === 'initialize') {
      send({ id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } });
    } else if (method === 'session/new') {
      editor = params.mcpServers.find(server => server.name === 'yank_note_editor');
      assert.ok(editor);
      send({ id, result: { sessionId, modes: { currentModeId: 'read-only' } } });
    } else if (method === 'session/prompt') {
      const prompt = params.prompt[0].text;
      const line = prompt.split('\n').find(line => line.startsWith('{"taskId":'));
      const { taskId } = JSON.parse(line);
      const context = await callEditor('get_editor_context', { taskId });
      assert.equal(context.document.name, '笔记 A.md');
      assert.equal(context.scope, 'document');
      const { text, revision } = await callEditor('read_document', { taskId, startLine: 1, endLine: 1 });
      assert.equal(text, '# 手动编辑成功');
      const result = await callEditor('apply_edits', {
        taskId, revision, operationId: 'mdai-test-title',
        edits: [{ start: 0, end: text.length, expected: text, text: '# Agent 修改成功' }],
      });
      assert.equal(result.changes.length, 1);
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
