import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { connectCodex } from '../src/browser-runtime.mjs'

const response = result => new Response(JSON.stringify({ result }))

test('embedded transport changes effort and streams the editor tool through prompt completion', { timeout: 2000 }, async t => {
  const browser = new EventTarget()
  const updates = []
  const calls = []
  const posted = new EventTarget()
  const catalog = {
    options: [{ id: 'model', label: 'Model' }],
    currentModelId: 'model',
    efforts: [{ id: 'high', label: 'High' }],
    currentEffortId: 'high',
  }
  let deliver
  browser.__newApp3CodexToken = 'fixture-token'
  browser.fetch = async (url, options) => {
    assert.equal(url, '/api/newapp3-codex')
    assert.equal(options.headers['X-NewApp3-Codex'], 'fixture-token')
    const payload = JSON.parse(options.body)
    calls.push({ payload, options })
    posted.dispatchEvent(new Event(payload.method))
    if (payload.method === 'connect') return response({ connectionId: 'fixture' })
    assert.equal(payload.connectionId, 'fixture')
    if (payload.method === 'newSession') return response('session')
    if (payload.method === 'setEffort') {
      assert.deepEqual(payload, {
        method: 'setEffort', connectionId: 'fixture', sessionId: 'session', effortId: 'high',
      })
      return response(catalog)
    }
    if (payload.method === 'prompt') return response({ stopReason: 'end_turn' })
    if (payload.method === 'poll') {
      return new Promise((resolve, reject) => {
        deliver = events => resolve(response({ events }))
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
    }
    return response(null)
  }
  globalThis.window = browser
  t.after(() => { delete globalThis.window })
  const connection = await connectCodex({
    callTool: async (name, args) => ({ name, args }),
    onUpdate: (update, sessionId) => updates.push([sessionId, update]),
  })
  t.after(() => connection.close())
  const sessionId = await connection.newSession()
  assert.deepEqual(await connection.setEffort(sessionId, 'high'), catalog)
  let finished = false
  const prompt = connection.prompt(sessionId, 'fixture request').then(result => {
    finished = true
    return result
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)

  const resultPosted = once(posted, 'toolResult')
  deliver([{ type: 'tool', id: 'tool-1', name: 'read_document', args: { taskId: 'task' } }])
  await resultPosted
  assert.deepEqual(calls.find(({ payload }) => payload.method === 'toolResult').payload, {
    method: 'toolResult', connectionId: 'fixture', id: 'tool-1',
    result: { name: 'read_document', args: { taskId: 'task' } },
  })
  assert.equal(finished, false)

  const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '最后一段' } }
  deliver([{ type: 'update', sessionId, update }, { type: 'promptComplete', sessionId }])
  assert.deepEqual(await prompt, { stopReason: 'end_turn' })
  assert.deepEqual(updates, [[sessionId, update]])

  const closed = once(posted, 'close')
  browser.dispatchEvent(new Event('pagehide'))
  await closed
  assert.equal(calls.at(-1).options.keepalive, true)
})
