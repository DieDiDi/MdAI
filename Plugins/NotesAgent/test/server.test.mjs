import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startNotesAgent } from '../server.mjs';

function mockRuntime() {
  const sessions = [];
  return {
    workspace: '/isolated-notes-agent',
    sessions,
    async detect() { return [{ id: 'codex', label: 'Codex', available: true }]; },
    async catalog() { return { models: [], modes: [], efforts: [] }; },
    async start(opts) {
      let emit;
      const session = {
        opts,
        sessionId: opts.resumeSessionId ?? 'new-session',
        backend: opts.backend,
        supportsImages: false,
        canCompact: false,
        models: () => [], modes: () => [], efforts: () => [],
        currentModel: () => undefined, currentMode: () => undefined, currentEffort: () => undefined,
        defaultModel: () => undefined,
        on(listener) { emit = listener; return () => { emit = undefined; }; },
        async prompt(input) {
          this.input = input;
          emit({ t: 'turn_start', turn: 'test-turn' });
          emit({ t: 'text', turn: 'test-turn', delta: '比较完成' });
          emit({ t: 'turn_end', turn: 'test-turn', stop: 'end_turn' });
        },
        async cancel() { this.cancelled = true; },
        async close() { this.closed = true; },
      };
      sessions.push(session);
      return session;
    },
  };
}

test('the new Agent owns its selected sources, event stream and saved profile', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notes-agent-test-'));
  const runtime = mockRuntime();
  const app = await startNotesAgent({ port: 0, dataDir: directory, runtime, embed: true });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const get = (path, headers) => fetch(app.url + path, { headers });
  const post = (path, body, headers) => fetch(app.url + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  assert.equal((await get('/api/agents', { Origin: 'http://example.org' })).status, 403);
  assert.equal((await get('/api/agents', { Origin: 'null' })).status, 403);
  const token = (await readFile(join(directory, 'embed-token'), 'utf8')).trim();
  const embedded = { Origin: 'null', Authorization: `Bearer ${token}` };
  const agentResponse = await get('/api/agents', embedded);
  assert.equal(agentResponse.headers.get('access-control-allow-origin'), 'null');
  assert.equal((await agentResponse.json())[0].id, 'codex');

  const options = { backend: 'codex', cwd: '/untrusted-path', brief: '比较 Markdown 资料。', resumeSessionId: 'resume-1' };
  const start = await post('/api/agent/start', options, embedded);
  const { connectionId, sessionId } = await start.json();
  assert.equal(sessionId, 'resume-1');
  assert.equal(runtime.sessions[0].opts.cwd, runtime.workspace);
  const stream = await get(`/api/agent/events?connectionId=${connectionId}&embed_token=${token}`, { Origin: 'null' });
  const reader = stream.body.getReader();
  const input = { text: '来源 A：草稿 v2\n来源 B：结论\n请比较。' };
  const prompt = await post('/api/agent/action', { connectionId, method: 'prompt', args: { input } }, embedded);
  assert.equal(prompt.status, 200);
  assert.deepEqual(runtime.sessions[0].input, input);
  const decoder = new TextDecoder();
  let received = '';
  while (!received.includes('"turn_end"')) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    received += decoder.decode(value, { stream: true });
  }
  assert.match(received, /比较完成/);
  await reader.cancel();
  const stop = await post('/api/agent/action', { connectionId, method: 'cancel' }, embedded);
  assert.equal(stop.status, 200);
  assert.equal(runtime.sessions[0].cancelled, true);
  const close = await post('/api/agent/action', { connectionId, method: 'close' }, embedded);
  assert.equal(close.status, 200);
  assert.equal(runtime.sessions[0].closed, true);

  const state = { key: 'session-1', value: JSON.stringify({ title: '比较 A、B' }) };
  assert.equal((await post('/api/storage', state, embedded)).status, 200);
  assert.deepEqual(await (await get('/api/storage')).json(), { [state.key]: state.value });
});

test('only an authorized explicit repair can install the fixed Codex bridge', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'notes-agent-install-test-'));
  const runtime = mockRuntime();
  const installed = [];
  runtime.installBridge = async backend => { installed.push(backend); };
  const app = await startNotesAgent({ port: 0, dataDir: directory, runtime, embed: true });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const token = (await readFile(join(directory, 'embed-token'), 'utf8')).trim();
  const headers = { 'Content-Type': 'application/json', Origin: 'null', Authorization: `Bearer ${token}` };
  const url = app.url + '/api/agent/install-bridge';
  const post = (body, extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });

  assert.equal((await fetch(app.url + '/api/agents', { headers })).status, 200);
  assert.equal((await fetch(url, { headers })).status, 404);
  assert.equal((await post({ backend: 'codex' }, { Authorization: '' })).status, 403);
  assert.equal((await post({ backend: 'codex' }, { Origin: 'https://external.example' })).status, 403);
  assert.equal((await post({ backend: 'codex' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ backend: 'custom' })).status, 400);
  assert.equal((await post({ backend: 'codex', packageName: 'cannot-be-chosen-by-the-client' })).status, 400);
  assert.deepEqual(installed, []);
  assert.equal((await post({ backend: 'codex' })).status, 200);
  assert.deepEqual(installed, ['codex']);
});
