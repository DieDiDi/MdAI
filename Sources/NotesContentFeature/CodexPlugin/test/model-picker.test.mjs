import assert from 'node:assert/strict'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const requireYankNote = createRequire(new URL('../../../../Vendor/YankNote/package.json', import.meta.url))

test('combined picker switches Codex effort and searches the pi model catalog', async t => {
  const { Window } = await import(pathToFileURL(requireYankNote.resolve('happy-dom')))
  const window = new Window()
  const document = window.document
  const globals = { window, document, Element: window.Element, SVGElement: window.SVGElement }
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  const vue = requireYankNote('vue')
  const { createSessionPicker } = await import('../src/session-picker.mjs')
  const codexOptions = [
    { id: 'gpt-fixture', label: 'GPT Fixture', description: 'Fast model' },
    { id: 'gpt-reasoning', label: 'GPT Reasoning' },
  ]
  const piOptions = Array.from({ length: 20 }, (_, i) => ({
    id: `fixture-provider/model-${i}`, label: `fixture-provider/Model ${i}`,
  }))
  const effortOptions = [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }]
  const codex = {
    options: codexOptions, currentModelId: codexOptions[0].id, defaultModelId: codexOptions[0].id,
    efforts: effortOptions, currentEffortId: 'low', defaultEffortId: 'low',
  }
  const pi = {
    options: piOptions, currentModelId: piOptions[0].id, defaultModelId: piOptions[0].id,
    efforts: [], currentEffortId: null,
  }
  const state = vue.reactive({
    agentId: 'codex', agents: [{ id: 'codex', label: 'Codex' }, { id: 'pi', label: 'Pi' }],
    active: { uri: '/fixture.md' }, conversation: { entries: [] }, sessionOptions: null,
    modelBusy: false, running: null, agentSwitching: false, error: '',
  })
  const changes = []
  let loads = 0
  const picker = createSessionPicker({ lib: { vue } }, {
    state,
    async checkAgents() {},
    async loadSessionOptions() {
      loads++
      state.active = { ...state.active }
      state.sessionOptions ??= state.agentId === 'codex' ? codex : pi
      return state.sessionOptions
    },
    async selectSessionModel(id) {
      changes.push([state.agentId, 'model', id])
      if (id === 'gpt-reasoning') throw new Error('fixture model failure')
      return (state.sessionOptions = { ...state.sessionOptions, currentModelId: id })
    },
    async selectSessionEffort(id) {
      changes.push([state.agentId, 'effort', id])
      return (state.sessionOptions = { ...state.sessionOptions, currentEffortId: id })
    },
    async selectAgent(id) {
      state.agentId = id
      state.sessionOptions = null
      state.conversation = { entries: [] }
    },
  })
  const element = document.createElement('div')
  element.className = 'mdai-actions'
  document.body.append(element)
  const app = vue.createApp(picker)
  app.mount(element)
  t.after(async () => {
    app.unmount()
    for (const [key, property] of Object.entries(previous)) {
      if (property) Object.defineProperty(globalThis, key, property)
      else delete globalThis[key]
    }
    await window.happyDOM.close()
  })

  const trigger = element.querySelector('.pick--model')
  assert.match(trigger.textContent, /Codex/)
  assert.equal(loads, 0)
  trigger.click()
  await setImmediate()
  assert.equal(loads, 1)
  assert.equal(element.querySelector('.menu__d').textContent, 'Fast model')
  assert.equal(element.querySelector('.mdd__tag').textContent, '默认')
  const slider = element.querySelector('[role=slider]')
  assert.equal(slider.getAttribute('aria-valuenow'), '0')
  assert.equal(element.querySelector('.eff__rec').textContent, '推荐')
  slider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await setTimeout(280)
  assert.deepEqual(changes[0], ['codex', 'effort', 'high'])
  assert.equal(element.querySelector('.eff__cur').textContent, 'High')
  assert.match(trigger.textContent, /GPT FixtureHigh/)

  element.querySelector('[role=menuitemradio][data-id=gpt-reasoning]').click()
  await setImmediate()
  assert.match(state.error, /fixture model failure/)
  assert.match(trigger.textContent, /GPT FixtureHigh/)
  trigger.click()
  await setImmediate()

  element.querySelector('[role=radio][data-id=pi]').click()
  await setImmediate()
  assert.equal(state.agentId, 'pi')
  assert.equal(element.querySelector('[role=radio][data-id=pi]').getAttribute('aria-checked'), 'true')
  assert.equal(element.querySelector('[role=slider]'), null)
  const search = element.querySelector('input.mdd__qi')
  search.value = 'model-19'
  search.dispatchEvent(new window.Event('input', { bubbles: true }))
  const rows = element.querySelectorAll('[role=menuitemradio]')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, piOptions[19].id)
  rows[0].click()
  await setImmediate()
  assert.deepEqual(changes.at(-1), ['pi', 'model', piOptions[19].id])
  assert.match(trigger.textContent, /Model 19/)
  assert.equal(document.activeElement, trigger)
})
