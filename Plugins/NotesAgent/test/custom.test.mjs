import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startNotesAgent } from '../server.mjs';

const fixture = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [launches, argument] = process.argv.slice(2);
appendFileSync(launches, 'started\\n');
const send = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} });
  if (method === 'session/new') return reply({
    sessionId: 'custom-test',
    models: { currentModelId: process.env.TEST_CUSTOM_MODEL,
      availableModels: [{ modelId: process.env.TEST_CUSTOM_MODEL, name: 'Test model' }] },
    modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] },
  });
  if (method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: argument + ' / ' + process.env.TEST_CUSTOM_MODEL },
    } } });
    return reply({ stopReason: 'end_turn' });
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: 'Method not found' } });
});
`;

test('Custom uses the saved ACP executable, literal arguments and environment', { timeout: 15_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'notes-agent-custom-'));
  const script = join(directory, 'custom agent.mjs');
  const launches = join(directory, 'launches');
  await writeFile(script, fixture);
  let app;
  t.after(async () => {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  });
  app = await startNotesAgent({ port: 0, dataDir: directory });
  const get = (path, signal) => fetch(app.url + path, { signal });
  const post = (path, body) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const customStatus = async () => (await (await get('/api/agents')).json()).find((agent) => agent.id === 'custom');
  const configure = async (customAgent) => {
    const response = await post('/api/storage', { key: 'settings', value: JSON.stringify({ backend: 'custom', customAgent }) });
    assert.equal(response.status, 200);
  };
  const start = { backend: 'custom', brief: 'Test summary.' };
  assert.equal((await customStatus()).available, false);
  assert.equal((await post('/api/agent/start', start)).ok, false);

  const config = {
    label: 'Fixture Agent', command: process.execPath, args: [script, launches, 'literal & argument'],
    env: { TEST_CUSTOM_MODEL: 'custom-first' },
  };
  await configure(config);
  assert.deepEqual(await customStatus(), { id: 'custom', label: 'Fixture Agent', available: true });
  assert.ok(!(await readdir(directory)).includes('launches'), 'checking readiness does not launch the executable');
  const catalog = async () => (await post('/api/agent/catalog', { backend: 'custom' })).json();
  assert.equal((await catalog()).model, 'custom-first');
  await configure({ ...config, env: { TEST_CUSTOM_MODEL: 'custom-second' } });
  assert.equal((await catalog()).model, 'custom-second');
  assert.ok(!(await readdir(directory)).some((name) => name.startsWith('custom-probe-')));

  const response = await post('/api/agent/start', start);
  assert.equal(response.status, 200);
  const { connectionId, backend } = await response.json();
  assert.equal(backend, 'custom');
  const action = (method, args) => post('/api/agent/action', { connectionId, method, args });
  const stream = await get(`/api/agent/events?connectionId=${connectionId}`, AbortSignal.timeout(4_000));
  const reader = stream.body.getReader();
  try {
    assert.equal((await action('prompt', { input: { text: 'Hello' } })).status, 200);
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('turn_end')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      received += decoder.decode(value, { stream: true });
    }
    assert.match(received, /literal & argument \/ custom-second/);
  } finally {
    await reader.cancel();
  }
  assert.equal((await action('close')).status, 200);
  assert.equal((await post('/api/agent/start', { ...start, resumeSessionId: 'old' })).ok, false);
});
