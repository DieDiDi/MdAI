import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPanelSettingsStore, createSafeStorageKeychain } from '../src/panel-settings-store.mjs'

async function fixture(t, keychain) {
  const directory = await mkdtemp(join(tmpdir(), 'pmaster4-settings-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, store: createPanelSettingsStore(directory, keychain) }
}

test('migrates the prior Agent preference and preserves concurrent updates per Agent', async t => {
  const { directory, store } = await fixture(t)
  await writeFile(join(directory, 'preferred-agent'), 'pi\n')
  assert.equal((await store.get()).backend, 'pi')

  await Promise.all([
    store.set({ model: { codex: 'gpt-fixture' }, effort: { codex: 'low' } }),
    store.set({ model: { pi: 'provider/model' }, mode: { pi: 'selection' } }),
    store.set({ appearance: { textSize: 'large' }, enterToSend: false }),
  ])
  await store.set({ backend: 'codex', appearance: { accent: '#CC2936' } })
  const settings = await createPanelSettingsStore(directory).get()
  assert.equal(settings.backend, 'codex')
  assert.equal(await readFile(join(directory, 'preferred-agent'), 'utf8'), 'codex\n')
  assert.deepEqual(settings.model, { codex: 'gpt-fixture', pi: 'provider/model' })
  assert.deepEqual(settings.effort, { codex: 'low' })
  assert.deepEqual(settings.mode, { pi: 'selection' })
  assert.equal(settings.appearance.textSize, 'large')
  assert.equal(settings.appearance.accent, '#cc2936')
  assert.equal(settings.enterToSend, false)
  await assert.rejects(store.set({ mode: { pi: 'full-access' } }), /默认选项/)
  assert.deepEqual(await store.get(), settings)
})

test('sends credentials only through the Keychain adapter', async t => {
  const credentials = new Map()
  const { directory, store } = await fixture(t, async (method, id, key) => {
    if (method === 'set') credentials.set(id, key)
    if (method === 'delete') credentials.delete(id)
    if (method === 'has') return credentials.has(id)
    if (method === 'get') return credentials.get(id) ?? null
  })
  assert.deepEqual(await store.authOptions('codex'), { mode: 'subscription' })
  assert.equal(await store.authOptions('pi'), undefined)
  await store.set({ auth: { codex: 'api-key' } })
  await assert.rejects(store.authOptions('codex'), /保存 API 密钥/)
  await assert.rejects(store.setApiKey('pi', 'fixture-key'), /自己配置的服务商/)
  await assert.rejects(store.setApiKey('codex', 'bad\nkey'), /格式无效/)
  await store.setApiKey('codex', 'fixture-key')
  assert.equal(await store.hasApiKey('codex'), true)
  assert.deepEqual(await store.authOptions('codex'), { mode: 'api-key', key: 'fixture-key' })
  assert.equal((await readFile(join(directory, 'panel-settings.json'), 'utf8')).includes('fixture-key'), false)
  await store.setApiKey('codex', null)
  assert.equal(await store.hasApiKey('codex'), false)
})

test('stores bounded data images separately and clears them when resetting settings', async t => {
  const { store } = await fixture(t)
  const image = 'data:image/jpeg;base64,AA=='
  await assert.rejects(store.setBackgroundImage('data:image/svg+xml;base64,AA=='), /有效的图片/)
  await store.setBackgroundImage(image)
  await store.set({ backend: 'opencode' })
  assert.equal(await store.getBackgroundImage(), image)
  const defaults = await store.reset()
  assert.equal(defaults.backend, 'codex')
  assert.equal(await store.getBackgroundImage(), null)
})

test('persists only ciphertext through Electron safeStorage and restores credentials after reopening', async t => {
  const { directory } = await fixture(t)
  const key = 'fixture-key'
  const encrypted = Buffer.from('fixture ciphertext', 'utf8')
  let available = true
  const safeStorage = {
    isEncryptionAvailable: () => available,
    encryptString(value) {
      assert.equal(value, key)
      return encrypted
    },
    decryptString(value) {
      assert.deepEqual(value, encrypted)
      return key
    },
  }
  const newStore = () => createPanelSettingsStore(directory, createSafeStorageKeychain(directory, safeStorage))
  const store = newStore()
  await store.set({ auth: { 'claude-code': 'api-key' } })
  await store.setApiKey('claude-code', key)
  const file = join(directory, 'claude-code.key')
  assert.equal(await readFile(file, 'utf8'), encrypted.toString('base64'))
  assert(!String(await readFile(join(directory, 'panel-settings.json'))).includes(key))
  const reopened = newStore()
  assert.equal(await reopened.hasApiKey('claude-code'), true)
  assert.deepEqual(await reopened.authOptions('claude-code'), { mode: 'api-key', key })
  available = false
  await assert.rejects(reopened.setApiKey('claude-code', key), /系统凭据加密不可用/)
  await assert.rejects(reopened.authOptions('claude-code'), /系统凭据加密不可用/)
  assert.equal(await readFile(file, 'utf8'), encrypted.toString('base64'))
  await reopened.setApiKey('claude-code', null)
  assert.equal(await reopened.hasApiKey('claude-code'), false)
})
