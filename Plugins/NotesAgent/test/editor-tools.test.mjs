import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startNotesAgent } from '../server.mjs';

test('PMaster editor tool permits one acknowledged replacement per authorized prompt', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notes-agent-editor-'));
  let mcp;
  const runtime = {
    workspace: directory,
    async start(options) {
      mcp = (method, params, headers = options.editorMcp.headers) => fetch(options.editorMcp.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...Object.fromEntries(headers.map(h => [h.name, h.value])) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(5_000),
      });
      return {
        sessionId: 'mock-session', backend: 'codex', supportsEditorEdits: true,
        models: () => [], modes: () => [], efforts: () => [],
        currentModel: () => undefined, currentMode: () => undefined, currentEffort: () => undefined,
        defaultModel: () => undefined, on: () => () => {},
        async prompt(input) {
          const call = value => mcp('tools/call', { name: 'replace_range', arguments: { text: value } })
            .then(response => response.json()).then(reply => reply.result);
          if (input.text === 'unauthorized') {
            assert.equal((await call('blocked')).isError, true);
            return;
          }
          const result = await call('**新文字**');
          if (input.text === 'stale') {
            assert.equal(result.isError, true);
            assert.equal(result.content[0].text, '原选区已变化。');
          } else {
            assert.equal(result.content[0].text, '{"applied":true}');
          }
          assert.equal((await call('blocked retry')).isError, true);
        },
        async close() {},
      };
    },
  };
  const app = await startNotesAgent({ port: 0, dataDir: directory, runtime, editorTools: true });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const post = (path, body) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(5_000),
  });
  const { connectionId, supportsEditorEdits } = await (await post('/api/agent/start', {
    backend: 'codex', brief: 'Mock editor conversation.',
  })).json();
  assert.equal(supportsEditorEdits, true);
  const act = (method, args) => post('/api/agent/action', { connectionId, method, args });
  assert.equal((await mcp('tools/list', {}, [])).status, 403);
  const listed = await (await mcp('tools/list')).json();
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['replace_range']);
  const stream = await fetch(app.url + '/api/agent/events?connectionId=' + connectionId, {
    signal: AbortSignal.timeout(5_000),
  });
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const nextEditorEvent = async () => {
    for (;;) {
      const separator = buffer.indexOf('\n\n');
      if (separator < 0) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        buffer += chunk.value;
        continue;
      }
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6));
    }
  };
  assert.equal((await act('prompt', { input: { text: 'unauthorized' } })).status, 200);
  for (const text of ['edit', 'stale']) {
    const prompt = act('prompt', { input: { text }, editorEdit: true });
    const event = await nextEditorEvent();
    assert.equal(event.t, 'editor_replace');
    assert.equal(event.text, '**新文字**');
    assert.equal((await act('editorResult', { id: 'unrelated-request', applied: true })).status, 200);
    assert.equal((await act('editorResult', {
      id: event.id, applied: text === 'edit', error: '原选区已变化。',
    })).status, 200);
    assert.equal((await prompt).status, 200);
  }
  await reader.cancel();
});
