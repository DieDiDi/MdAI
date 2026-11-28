// @vitest-environment node
import { once } from 'events'
import type { AddressInfo } from 'net'
import Koa from 'koa'
import { createCodexBridge } from '../newapp3-codex'

class EditorError extends Error {
  constructor (readonly code: string, message: string) { super(message) }
}

type Runtime = NonNullable<Parameters<typeof createCodexBridge>[1]>
type Callbacks = Parameters<ReturnType<Runtime>['connectCodex']>[0]

type Transport = Awaited<ReturnType<ReturnType<Runtime>['connectCodex']>>
type SessionOptionMethods = Pick<Transport, 'models' | 'setModel' | 'setEffort'>

async function openBridge (
  prompt: (callbacks: Callbacks, sessionId: string, text: string) => Promise<unknown>,
  optionMethods?: SessionOptionMethods,
  createPanelSettingsStore?: ReturnType<Runtime>['createPanelSettingsStore']
) {
  const token = 'test-token'
  const cancel = vi.fn()
  const close = vi.fn(async () => {})
  const connect = vi.fn(async (callbacks: Callbacks) => ({
    newSession: async () => 'known-session',
    prompt: (sessionId: string, text: string) => prompt(callbacks, sessionId, text),
    cancel,
    close,
    ...optionMethods,
  }))
  const bridge = createCodexBridge(token, () => ({
    EditorError,
    connectCodex: connect,
    findAgentOption: value => typeof value === 'string' && ['codex', 'pi'].includes(value) ? { id: value } : undefined,
    createPanelSettingsStore,
  }), createPanelSettingsStore ? '/unused/fake-settings' : undefined)
  const app = new Koa()
  app.use(bridge.handle)
  const http = app.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/newapp3-codex`

  async function request (body: Record<string, unknown>, key = token) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NewApp3-Codex': key },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  return {
    request, cancel, close, connect,
    async dispose () {
      await bridge.shutdown()
      http.closeAllConnections()
      await new Promise<void>(resolve => http.close(() => resolve()))
    },
  }
}

describe('NewApp3 Codex bridge', () => {
  test('owns a single connection, preserves streamed updates and relays tool errors', async () => {
    const service = await openBridge(async (callbacks, sessionId) => {
      expect(callbacks.mayApprove(sessionId)).toBe(true)
      expect(callbacks.mayApprove('different-session')).toBe(false)
      callbacks.onUpdate({ content: 'before' }, sessionId)
      await expect(callbacks.callTool('apply_edits', { taskId: 'note' })).rejects.toMatchObject({
        code: 'conflict', message: '正文已更新',
      })
      callbacks.onUpdate({ content: 'after' }, sessionId)
      return { stopReason: 'end_turn' }
    })
    const { request } = service
    try {
      expect(await request({ method: 'connect' }, 'wrong')).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } })
      const { connectionId } = (await request({ method: 'connect' })).body.result
      expect(await request({ method: 'connect' })).toMatchObject({ status: 409, body: { error: { code: 'busy' } } })
      const sessionId = (await request({ method: 'newSession', connectionId })).body.result
      expect(await request({ method: 'prompt', connectionId, sessionId: 'not-registered', text: 'Hi' }))
        .toMatchObject({ status: 409, body: { error: { code: 'invalid_session' } } })
      const prompt = request({ method: 'prompt', connectionId, sessionId, text: 'Hi' })
      const first = (await request({ method: 'poll', connectionId })).body.result.events
      expect(first).toMatchObject([
        { type: 'update', update: { content: 'before' }, sessionId },
        { type: 'tool', name: 'apply_edits', args: { taskId: 'note' } },
      ])
      expect(await request({
        method: 'toolResult', connectionId, id: first[1].id, error: { code: 'conflict', message: '正文已更新' },
      })).toMatchObject({ status: 200, body: { result: null } })
      expect((await request({ method: 'poll', connectionId })).body.result.events).toEqual([
        { type: 'update', update: { content: 'after' }, sessionId },
        { type: 'promptComplete', sessionId },
      ])
      expect(await prompt).toMatchObject({ status: 200, body: { result: { stopReason: 'end_turn' } } })
      await request({ method: 'close', connectionId })
      expect(service.close).toHaveBeenCalledOnce()
    } finally {
      await service.dispose()
    }
  })

  test('keeps model changes within the active connection and blocks overlapping turns', async () => {
    let modelId = 'first'
    const options = [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }]
    const entered = new EventTarget()
    let finishChange: () => void = () => {}
    const heldChange = new Promise<void>(resolve => { finishChange = resolve })
    const models = () => ({ options, currentModelId: modelId, efforts: [], currentEffortId: null })
    const service = await openBridge(async () => ({ stopReason: 'end_turn' }), {
      models,
      async setModel (_sessionId, nextId) {
        entered.dispatchEvent(new Event('set'))
        await heldChange
        modelId = nextId
        return models()
      },
    })
    const { request } = service
    try {
      const { connectionId } = (await request({ method: 'connect' })).body.result
      const sessionId = (await request({ method: 'newSession', connectionId })).body.result
      expect(await request({ method: 'models', connectionId, sessionId })).toMatchObject({
        status: 200, body: { result: { options, currentModelId: 'first' } },
      })
      expect(await request({ method: 'setModel', connectionId, sessionId: 'foreign', modelId: 'second' }))
        .toMatchObject({ status: 409, body: { error: { code: 'invalid_session' } } })
      const started = once(entered, 'set')
      const changed = request({ method: 'setModel', connectionId, sessionId, modelId: 'second' })
      await started
      expect(await request({ method: 'prompt', connectionId, sessionId, text: 'test' }))
        .toMatchObject({ status: 409, body: { error: { code: 'busy' } } })
      finishChange()
      expect(await changed).toMatchObject({
        status: 200, body: { result: { options, currentModelId: 'second' } },
      })
      expect(await request({ method: 'models', connectionId, sessionId })).toMatchObject({
        status: 200, body: { result: { options, currentModelId: 'second' } },
      })
    } finally {
      finishChange()
      await service.dispose()
    }
  })

  test('isolates effort selection and rejects changes during an active turn', async () => {
    const catalog = {
      options: [{ id: 'model', label: 'Model' }],
      currentModelId: 'model',
      efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
      currentEffortId: 'low',
      defaultEffortId: 'low',
    }
    const setEffort = vi.fn(async (_sessionId: string, effortId: string) => {
      catalog.currentEffortId = effortId
      return catalog
    })
    const service = await openBridge(async callbacks => {
      await callbacks.callTool('read_document', { taskId: 'note' })
      return { stopReason: 'end_turn' }
    }, { models: () => catalog, setEffort })
    const { request } = service
    try {
      const { connectionId } = (await request({ method: 'connect' })).body.result
      const sessionId = (await request({ method: 'newSession', connectionId })).body.result
      const change = { method: 'setEffort', connectionId, sessionId, effortId: 'high' }
      expect(await request({ ...change, connectionId: 'foreign' }))
        .toMatchObject({ status: 409, body: { error: { code: 'disconnected' } } })
      expect(await request({ ...change, sessionId: 'foreign' }))
        .toMatchObject({ status: 409, body: { error: { code: 'invalid_session' } } })

      const prompt = request({ method: 'prompt', connectionId, sessionId, text: 'Hi' })
      const [tool] = (await request({ method: 'poll', connectionId })).body.result.events
      expect(tool.type).toBe('tool')
      expect(await request(change)).toMatchObject({ status: 409, body: { error: { code: 'busy' } } })
      expect(setEffort).not.toHaveBeenCalled()

      await request({ method: 'toolResult', connectionId, id: tool.id, result: 'example' })
      expect(await prompt).toMatchObject({ status: 200, body: { result: { stopReason: 'end_turn' } } })
      expect(await request(change)).toEqual({
        status: 200, body: { result: { ...catalog, currentEffortId: 'high' } },
      })
      expect(setEffort).toHaveBeenCalledExactlyOnceWith(sessionId, 'high')
      expect(await request({ method: 'models', connectionId, sessionId })).toEqual({
        status: 200, body: { result: { ...catalog, currentEffortId: 'high' } },
      })
    } finally {
      await service.dispose()
    }
  })

  test('persists the Agent default, applies saved credentials, and probes a catalog separately', async () => {
    let backend = 'codex'
    let key: string | undefined
    const catalog = {
      options: [{ id: 'fixture-model', label: 'Fixture model' }],
      currentModelId: 'fixture-model',
      efforts: [],
      currentEffortId: null,
    }
    const service = await openBridge(async () => ({ stopReason: 'end_turn' }), { models: () => catalog }, () => ({
      async get () { return { backend } },
      async set (patch) { backend = (patch as { backend: string }).backend; return { backend } },
      async reset () { backend = 'codex'; return { backend } },
      async getBackgroundImage () { return null },
      async setBackgroundImage () {},
      async hasApiKey () { return !!key },
      async setApiKey (_agentId, value) { key = typeof value === 'string' ? value : undefined },
      async authOptions (agentId) {
        return agentId === 'codex' && key ? { mode: 'api-key', key } : undefined
      },
    }))
    const { request } = service
    try {
      expect(await request({ method: 'setPanelSettings', patch: { backend: 'pi' } }, 'wrong')).toMatchObject({
        status: 403,
      })
      await request({ method: 'setPanelSettings', patch: { backend: 'pi' } })
      expect((await request({ method: 'getAgentPreference' })).body.result).toEqual({ agentId: 'pi' })
      await request({ method: 'setAgentPreference', agentId: 'codex' })
      expect((await request({ method: 'getPanelSettings' })).body.result).toEqual({ backend: 'codex' })
      expect((await request({ method: 'setAgentApiKey', agentId: 'codex', key: 'fixture-key' })).body.result).toBeNull()
      expect((await request({ method: 'hasAgentApiKey', agentId: 'codex' })).body.result).toBe(true)
      const opened = await request({ method: 'connect', agentId: 'codex', auth: { key: 'untrusted-browser-key' } })
      const connectionId = opened.body.result.connectionId
      expect(JSON.stringify(opened).includes('fixture-key')).toBe(false)
      expect(service.connect.mock.calls[0][0].auth).toEqual({ mode: 'api-key', key: 'fixture-key' })
      expect(await request({ method: 'getAgentCatalog', agentId: 'pi' })).toEqual({
        status: 200, body: { result: catalog },
      })
      expect(service.connect.mock.calls[1][0].agentId).toBe('pi')
      expect(service.connect.mock.calls[1][0].mayApprove('known-session')).toBe(false)
      expect(service.close).toHaveBeenCalledTimes(1)
      expect((await request({ method: 'newSession', connectionId })).body.result).toBe('known-session')
    } finally {
      await service.dispose()
    }
  })

  test('cancelling a turn drops approval and unblocks a pending editor tool', async () => {
    const service = await openBridge(async (callbacks, sessionId) => {
      await expect(callbacks.callTool('read_document', { taskId: 'note' })).rejects.toMatchObject({
        code: 'task_inactive',
      })
      expect(callbacks.mayApprove(sessionId)).toBe(false)
      return { stopReason: 'cancelled' }
    })
    const { request } = service
    try {
      const { connectionId } = (await request({ method: 'connect' })).body.result
      const sessionId = (await request({ method: 'newSession', connectionId })).body.result
      const prompt = request({ method: 'prompt', connectionId, sessionId, text: 'Hi' })
      expect((await request({ method: 'poll', connectionId })).body.result.events[0].type).toBe('tool')
      await request({ method: 'cancel', connectionId, sessionId })
      expect(service.cancel).toHaveBeenCalledWith(sessionId)
      expect(await prompt).toMatchObject({ body: { result: { stopReason: 'cancelled' } } })
    } finally {
      await service.dispose()
    }
  })
})
