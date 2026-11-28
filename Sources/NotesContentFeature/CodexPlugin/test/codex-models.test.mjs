import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSessionOptions } from '../src/session-options.mjs'

const legacy = {
  availableModels: [
    { modelId: 'one[low]', name: 'One (low)' },
    { modelId: 'two[medium]', name: 'Two (medium)' },
    { modelId: 'two[low]', name: 'Two (low)' },
  ],
  currentModelId: 'one[low]',
}

function codexConfig(model, effort, levels = ['low', 'medium', 'high']) {
  return [
    {
      id: 'account-model', category: 'model', currentValue: model,
      options: [
        { group: 'Suggested', options: [
          { value: 'one', name: 'One', description: 'First model' },
          { value: 'two', name: 'Two' },
        ] },
        { value: 'two-alias', name: 'Two (alternative)' },
      ],
    },
    ...(effort ? [{
      id: 'reasoning_effort', category: 'thought_level', currentValue: effort,
      options: levels.map(value => ({ value, name: value, description: `Use ${value} reasoning` })),
      _meta: { jetbrains: { air: { recommendedValue: 'medium' } } },
    }] : []),
  ]
}

test('exposes Codex model and reasoning options and trusts the session configuration response', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
      return { configOptions: codexConfig('two-alias', 'low', ['low', 'medium']) }
    },
  }, 'codex')
  settings.add({ sessionId: 'note', configOptions: codexConfig('one', 'high'), models: legacy })
  settings.add({ sessionId: 'other-note', configOptions: codexConfig('one', 'high') })
  assert.deepEqual(settings.models('note'), {
    currentModelId: 'one',
    defaultModelId: 'one',
    options: [
      { id: 'one', label: 'One', description: 'First model' },
      { id: 'two', label: 'Two' },
      { id: 'two-alias', label: 'Two (alternative)' },
    ],
    currentEffortId: 'high',
    defaultEffortId: 'medium',
    efforts: ['low', 'medium', 'high'].map(id => ({ id, label: id, description: `Use ${id} reasoning` })),
  })
  const result = await settings.setModel('note', 'two')
  assert.equal(result.currentModelId, 'two-alias')
  assert.equal(result.currentEffortId, 'low')
  assert.deepEqual(result.efforts.map(option => option.id), ['low', 'medium'])
  assert.equal(settings.models('other-note').currentModelId, 'one')
  assert.equal(settings.models('other-note').currentEffortId, 'high')
  assert.deepEqual(calls, [{
    method: 'session/set_config_option',
    params: { sessionId: 'note', configId: 'account-model', value: 'two' },
  }])
})

test('sets Codex reasoning effort on its own ACP option and respects an update-only acknowledgement', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
      settings.update('note', { configOptions: codexConfig('one', 'medium') })
      return {}
    },
  }, 'codex')
  settings.add({ sessionId: 'note', configOptions: codexConfig('one', 'low') })
  assert.equal((await settings.setEffort('note', 'high')).currentEffortId, 'medium')
  assert.equal(settings.models('note').currentModelId, 'one')
  assert.deepEqual(calls, [{
    method: 'session/set_config_option',
    params: { sessionId: 'note', configId: 'reasoning_effort', value: 'high' },
  }])
  await assert.rejects(settings.setEffort('note', 'invalid'), /当前模型/)
  assert.equal(calls.length, 1)
})

test('shows legacy Codex models and levels separately, preserving their exact wire IDs', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
    },
  }, 'codex')
  settings.add({ sessionId: 'note', models: legacy })
  let catalog = settings.models('note')
  assert.equal(catalog.currentModelId, 'one')
  assert.equal(catalog.currentEffortId, 'low')
  assert.deepEqual(catalog.efforts.map(option => option.id), ['low'])
  await assert.rejects(settings.setEffort('note', 'medium'), /当前模型/)
  await assert.rejects(settings.setModel('note', 'invalid'), /可选列表/)
  catalog = await settings.setModel('note', 'two')
  assert.equal(catalog.currentEffortId, 'low')
  assert.deepEqual(catalog.efforts.map(option => option.id), ['medium', 'low'])
  catalog = await settings.setEffort('note', 'medium')
  assert.equal(catalog.currentModelId, 'two')
  assert.equal(catalog.currentEffortId, 'medium')
  assert.deepEqual(calls, [
    { method: 'session/set_model', params: { sessionId: 'note', modelId: 'two[low]' } },
    { method: 'session/set_model', params: { sessionId: 'note', modelId: 'two[medium]' } },
  ])
})

test('falls back from Codex config only when the selected option has an exact legacy representation', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
      if (method === 'session/set_config_option') throw Object.assign(new Error('Method not found'), { rpc: { code: -32601 } })
    },
  }, 'codex')
  settings.add({ sessionId: 'note', configOptions: codexConfig('one', 'low'), models: legacy })
  assert.equal((await settings.setModel('note', 'two')).currentModelId, 'two')
  assert.equal((await settings.setEffort('note', 'medium')).currentEffortId, 'medium')
  await assert.rejects(settings.setEffort('note', 'high'), /无法切换/)
  assert.deepEqual(calls.map(({ method }) => method), [
    'session/set_config_option', 'session/set_model', 'session/set_config_option', 'session/set_model', 'session/set_config_option',
  ])
  assert.equal(calls[1].params.modelId, 'two[low]')
  assert.equal(calls[3].params.modelId, 'two[medium]')
})

test('shows a current model absent from the choices and retains it when the bridge rejects the change', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method) {
      calls.push(method)
      throw Object.assign(new Error('Model unavailable'), { rpc: { code: -32602 } })
    },
  }, 'codex')
  settings.add({ sessionId: 'note', configOptions: codexConfig('current-only'), models: legacy })
  assert.equal(settings.models('note').options[0].id, 'current-only')
  await assert.rejects(settings.setModel('note', 'two'), /Model unavailable/)
  assert.equal(settings.models('note').currentModelId, 'current-only')
  assert.deepEqual(calls, ['session/set_config_option'])
})

const piModels = ['provider-a/one', 'provider-b/two']
function piConfig(modelId, effort) {
  return [
    { id: 'model', category: 'model', currentValue: modelId, options: piModels.map(value => ({ value, name: value })) },
    { id: 'thought_level', category: 'thought_level', currentValue: effort, options: ['off', 'high'].map(value => ({ value, name: value })) },
    { id: 'mode', category: 'mode', currentValue: 'read-only', options: [{ value: 'read-only', name: 'Read only' }] },
  ]
}

test('lists Pi provider model IDs and preserves thinking when the new model offers the old level', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
      return { configOptions: piConfig(piModels[1], params.configId === 'model' ? 'off' : params.value) }
    },
  }, 'pi')
  settings.add({ sessionId: 'note', configOptions: piConfig(piModels[0], 'high') })
  const catalog = settings.models('note')
  assert.deepEqual(catalog.options.map(option => option.id), piModels)
  assert.deepEqual(catalog.efforts.map(option => option.id), ['off', 'high'])
  const result = await settings.setModel('note', piModels[1])
  assert.equal(result.currentModelId, piModels[1])
  assert.equal(result.currentEffortId, 'high')
  assert.deepEqual(calls, [
    { method: 'session/set_config_option', params: { sessionId: 'note', configId: 'model', value: piModels[1] } },
    { method: 'session/set_config_option', params: { sessionId: 'note', configId: 'thought_level', value: 'high' } },
  ])
})

test('uses legacy mode calls only for Pi thinking levels when no config option is present', async () => {
  const calls = []
  const settings = createSessionOptions({
    async request(method, params) {
      calls.push({ method, params })
    },
  }, 'pi')
  settings.add({
    sessionId: 'note',
    models: { availableModels: [{ modelId: piModels[0], name: 'One' }], currentModelId: piModels[0] },
    modes: { availableModes: [{ id: 'off', name: 'Thinking: off' }, { id: 'high', name: 'Thinking: high' }], currentModeId: 'off' },
  })
  assert.equal((await settings.setEffort('note', 'high')).currentEffortId, 'high')
  assert.deepEqual(calls, [{ method: 'session/set_mode', params: { sessionId: 'note', modeId: 'high' } }])
})
