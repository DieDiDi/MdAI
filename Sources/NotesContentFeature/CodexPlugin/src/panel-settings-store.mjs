// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-backend defaults merge follows zotero-mcp/plugin/src/zotero/defaults.ts.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { findAgentOption } from './agent-options.mjs'
import { DEFAULT_PANEL_SETTINGS } from './panel-settings-defaults.mjs'
import { isAppearanceImage, readAppearance } from './vendor/settings/appearance.ts'

const maxSettingsBytes = 64 * 1024
const maxImageBytes = 2 * 1024 * 1024
const maxKeyBytes = 4096
const authAgents = ['codex', 'claude-code']
const scopes = ['auto', 'read', 'selection', 'cursor', 'document']
const mapKeys = ['auth', 'model', 'effort', 'mode']
const booleanKeys = Object.keys(DEFAULT_PANEL_SETTINGS).filter(key => typeof DEFAULT_PANEL_SETTINGS[key] === 'boolean')
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)

function settingsPatch(value) {
  if (!object(value)) throw new Error('设置内容无效。')
  const patch = {}
  for (const [key, setting] of Object.entries(value)) {
    if (key === 'appearance' && object(setting)) {
      patch[key] = setting
    } else if (key === 'backend' && findAgentOption(setting)) {
      patch[key] = setting
    } else if (booleanKeys.includes(key) && typeof setting === 'boolean') {
      patch[key] = setting
    } else if (mapKeys.includes(key) && object(setting)) {
      const entries = Object.entries(setting)
      const valid = entries.every(([agent, id]) => {
        if (!findAgentOption(agent) || typeof id !== 'string') return false
        if (key === 'auth') return authAgents.includes(agent) && ['subscription', 'api-key'].includes(id)
        if (key === 'mode') return id === '' || scopes.includes(id)
        return id.length <= 512 && !/[\u0000-\u001f\u007f]/.test(id)
      })
      if (!valid) throw new Error('Agent 的默认选项无效。')
      patch[key] = Object.fromEntries(entries)
    } else {
      throw new Error('设置项无效。')
    }
  }
  return patch
}

function mergeSettings(current, patch) {
  return {
    ...current, ...patch,
    ...Object.fromEntries(mapKeys.map(key => [key, { ...current[key], ...patch[key] }])),
    appearance: readAppearance({ ...current.appearance, ...patch.appearance }),
  }
}

async function readOptional(path, limit) {
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    const { size } = stat
    if (!stat.isFile() || size > limit) throw new Error('设置文件过大。')
    const buffer = Buffer.alloc(size + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead > size) throw new Error('设置文件在读取时发生变化，请重试。')
    return buffer.toString('utf8', 0, bytesRead)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  } finally {
    await handle?.close()
  }
}

async function writeAtomically(path, data) {
  const partial = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(partial, data, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    await rename(partial, path)
  } finally {
    await rm(partial, { force: true })
  }
}

function checkedAuthAgent(agentId) {
  if (!authAgents.includes(agentId)) throw new Error('此 Agent 使用自己配置的服务商。')
}

function validApiKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= maxKeyBytes && /^[!-~]+$/.test(key)
}

function systemKeychain(method, agentId, key) {
  const resources = process.resourcesPath
  if (process.platform !== 'darwin' || !resources) throw new Error('系统钥匙串不可用。')
  return new Promise((resolve, reject) => {
    const helper = join(resources, '../MacOS/MdAIAgentKeychain')
    const child = spawn(helper, [method, agentId], { stdio: ['pipe', 'pipe', 'ignore'] })
    const chunks = []
    let length = 0
    const keychainError = () => new Error('无法访问系统钥匙串。请确认钥匙串已解锁，然后重试。')
    const timeout = setTimeout(() => {
      child.kill('SIGKILL')
      reject(keychainError())
    }, 45_000)
    child.stdout.on('data', chunk => {
      length += chunk.length
      if (length > maxKeyBytes) child.kill('SIGKILL')
      else chunks.push(chunk)
    })
    child.stdin.on('error', () => {})
    child.once('error', () => {
      clearTimeout(timeout)
      reject(keychainError())
    })
    child.once('close', code => {
      clearTimeout(timeout)
      if (code === 44 && (method === 'get' || method === 'has')) return resolve(method === 'has' ? false : null)
      if (code !== 0) return reject(keychainError())
      if (method === 'get') {
        const result = Buffer.concat(chunks).toString('utf8')
        return validApiKey(result) ? resolve(result) : reject(keychainError())
      }
      resolve(method === 'has' ? true : null)
    })
    child.stdin.end(key ?? '')
  })
}

export function createSafeStorageKeychain(directory, safeStorage) {
  return async (method, agentId, key) => {
    checkedAuthAgent(agentId)
    const file = join(directory, `${agentId}.key`)
    if (method === 'delete') {
      await rm(file, { force: true })
      return
    }
    if (method !== 'set') {
      const ciphertext = await readOptional(file, maxSettingsBytes)
      if (method === 'has') return ciphertext !== null
      if (ciphertext === null) return null
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用。')
      try {
        const decoded = safeStorage.decryptString(Buffer.from(ciphertext, 'base64'))
        if (validApiKey(decoded)) return decoded
      } catch { /* Report a corrupted or unreadable credential uniformly. */ }
      throw new Error('无法读取系统加密的 API 密钥，请重新保存。')
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用。')
    const ciphertext = safeStorage.encryptString(key).toString('base64')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeAtomically(file, ciphertext)
  }
}

export function createPanelSettingsStore(directory, keychain = systemKeychain) {
  const file = join(directory, 'panel-settings.json')
  const legacyBackend = join(directory, 'preferred-agent')
  const imageFile = join(directory, 'background-image.data')
  let pending = Promise.resolve()

  function update(operation) {
    const next = pending.then(operation)
    pending = next.catch(() => {})
    return next
  }

  async function load() {
    const text = await readOptional(file, maxSettingsBytes)
    if (text !== null) return mergeSettings(DEFAULT_PANEL_SETTINGS, settingsPatch(JSON.parse(text)))
    const selected = (await readOptional(legacyBackend, 128))?.trim()
    return mergeSettings(DEFAULT_PANEL_SETTINGS, findAgentOption(selected) ? { backend: selected } : {})
  }

  async function save(settings, previousBackend) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeAtomically(file, JSON.stringify(settings) + '\n')
    if (previousBackend !== settings.backend) {
      // The JSON settings are authoritative. This mirror is for previous app versions.
      await writeAtomically(legacyBackend, settings.backend + '\n').catch(() => {})
    }
    return settings
  }

  return {
    get: async () => { await pending; return await load() },
    set: patch => update(async () => {
      const current = await load()
      return await save(mergeSettings(current, settingsPatch(patch)), current.backend)
    }),
    reset: () => update(async () => {
      const settings = await save(mergeSettings(DEFAULT_PANEL_SETTINGS, {}))
      await rm(imageFile, { force: true })
      return settings
    }),
    getBackgroundImage: async () => {
      await pending
      const value = await readOptional(imageFile, maxImageBytes)
      return isAppearanceImage(value) ? value : null
    },
    setBackgroundImage: value => update(async () => {
      if (value === null) {
        await rm(imageFile, { force: true })
      } else {
        if (!isAppearanceImage(value)) throw new Error('请选择有效的图片，且不要超过 2 MB。')
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await writeAtomically(imageFile, value)
      }
    }),
    async hasApiKey(agentId) {
      checkedAuthAgent(agentId)
      await pending
      return await keychain('has', agentId)
    },
    async setApiKey(agentId, key) {
      checkedAuthAgent(agentId)
      if (key !== null && !validApiKey(key)) throw new Error('API 密钥格式无效。')
      await update(() => keychain(key === null ? 'delete' : 'set', agentId, key))
    },
    async authOptions(agentId) {
      if (!authAgents.includes(agentId)) return undefined
      await pending
      const settings = await load()
      const mode = settings.auth[agentId] ?? 'subscription'
      if (mode === 'subscription') return { mode }
      const key = await keychain('get', agentId)
      if (!key) throw new Error('请先在 Agent 设置里保存 API 密钥。')
      return { mode, key }
    },
  }
}
