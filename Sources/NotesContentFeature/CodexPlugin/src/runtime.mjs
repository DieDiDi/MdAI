import { spawn, execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { AcpClient } from './vendor/acp.ts'
import { MethodNotFound } from './vendor/jsonrpc.ts'
import { agentOptions } from './agent-options.mjs'
import { claudeEnvironment, resolveBackend } from './agent-backends.mjs'
import { createSessionOptions } from './session-options.mjs'
import { openMcp, serverName, tools } from './mcp.mjs'
import { preparePiEditor } from './pi-editor-tools.mjs'

export { detectAgents } from './agent-backends.mjs'

const run = promisify(execFile)
const windows = process.platform === 'win32'

function systemExecutable(name) {
  return win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${name}.exe`)
}

async function codexEnvironment(codex, nativeCodex, env, auth) {
  const childEnv = { ...env }
  delete childEnv.CODEX_PATH
  if (nativeCodex) childEnv.CODEX_PATH = nativeCodex
  const codexRun = args => run(codex.command, [...codex.args, ...args], {
    env: childEnv, timeout: 8_000, windowsHide: true,
  })
  if (auth?.mode !== 'api-key') {
    let login
    try {
      const { stdout, stderr } = await codexRun(['login', 'status'])
      login = stdout + stderr
    } catch (error) {
      if (error.code === 1 && /not logged in/i.test(error.stdout + error.stderr)) {
        throw new Error('Codex 尚未登录。请在终端执行 codex login 后重试。')
      }
      throw new Error(`无法读取 Codex 登录状态（${error.code ?? 'timeout'}）。`)
    }
    if (auth?.mode === 'subscription' && /(?:logged in.*using (?:an? )?api[ -]?key|api[ -]?key configured)/i.test(login)) {
      throw new Error('Codex CLI 当前使用 API 密钥。请选择 API 密钥模式，或在终端重新登录 ChatGPT。')
    }
  }
  let servers
  try {
    const { stdout } = await codexRun(['mcp', 'list', '--json'])
    servers = JSON.parse(stdout)
    if (!Array.isArray(servers) || servers.some(entry => typeof entry.name !== 'string')) throw new Error()
  } catch {
    throw new Error('无法检查 Codex 的 MCP 配置。请确认 codex mcp list --json 可正常运行。')
  }
  if (servers.some(entry => entry.name === serverName)) {
    throw new Error(`Codex 配置中已有名为 ${serverName} 的 MCP 服务器。请更改该服务器的名称后重试。`)
  }
  childEnv.CODEX_CONFIG = JSON.stringify({
    sandbox_mode: 'read-only', approval_policy: 'on-request', web_search: 'disabled',
    features: { shell_tool: false, unified_exec: false, apply_patch_freeform: false },
    mcp_servers: Object.fromEntries(servers.map(({ name, transport }) => [name, {
      enabled: false,
      ...(transport?.type === 'stdio' ? { command: windows ? systemExecutable('where') : '/usr/bin/false' } : { url: 'http://127.0.0.1:1' }),
    }])),
  })
  return childEnv
}

// The subscription/API-key split follows zotero-mcp/plugin/src/agent/env.ts.
// API-key Codex uses an isolated temporary home to preserve the shared CLI login.
function agentEnvironment(agentId, base, auth, cwd) {
  if (!auth || !['codex', 'claude-code'].includes(agentId)) return base
  const apiKey = auth.mode === 'api-key' && auth.key
  const env = { ...base }
  if (agentId === 'codex') {
    delete env.OPENAI_API_KEY
    delete env.CODEX_API_KEY
    delete env.DEFAULT_AUTH_REQUEST
    delete env.MODEL_PROVIDER
    if (apiKey) {
      delete env.CODEX_ACCESS_TOKEN
      delete env.CODEX_EXEC_SERVER_URL
      env.CODEX_HOME = join(cwd, '.codex')
      env.CODEX_SQLITE_HOME = env.CODEX_HOME
      env.CODEX_API_KEY = apiKey
      env.OPENAI_API_KEY = apiKey
      mkdirSync(env.CODEX_HOME, { mode: 0o700 })
      writeFileSync(join(env.CODEX_HOME, 'config.toml'), 'cli_auth_credentials_store = "ephemeral"\n', { mode: 0o600 })
    }
  } else {
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
    if (apiKey) {
      delete env.CLAUDE_CODE_OAUTH_TOKEN
      delete env.CLAUDE_CODE_USE_BEDROCK
      delete env.CLAUDE_CODE_USE_VERTEX
      delete env.CLAUDE_CODE_USE_FOUNDRY
      env.ANTHROPIC_API_KEY = apiKey
    }
  }
  return env
}

function redactKey(key) {
  return error => {
    if (key && typeof error?.message === 'string' && error.message.includes(key)) {
      throw new Error(error.message.split(key).join('••••'))
    }
    throw error
  }
}

function signalGroup(child, signal) {
  if (!child.pid) return
  try { process.kill(-child.pid, signal) } catch {
    try { child.kill(signal) } catch {}
  }
}

const spawner = {
  spawn(command, args, options) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { ...options, detached: !windows, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      child.once('error', reject)
      child.once('spawn', () => {
        child.stdin.on('error', () => {})
        child.stderr.setEncoding('utf8')
        const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity })
        let done = false
        const exited = new Promise(resolveExit => {
          child.once('exit', (code, signal) => {
            done = true
            if (!windows) signalGroup(child, 'SIGTERM')
            const drain = setTimeout(() => resolveExit(signal ? null : code), 200)
            drain.unref?.()
            child.once('close', () => {
              clearTimeout(drain)
              resolveExit(signal ? null : code)
            })
          })
        })
        resolve({
          write: data => child.stdin.write(data),
          onStdoutLine: listener => stdout.on('line', listener),
          onStderr: listener => child.stderr.on('data', listener),
          exited,
          async kill() {
            if (windows) {
              if (done) return
              // While the adapter is still alive, kill its descendants along with it.
              const taskkill = run(systemExecutable('taskkill'), ['/PID', String(child.pid), '/T', '/F'], {
                timeout: 3_000, windowsHide: true,
              }).catch(() => { if (!done) child.kill('SIGKILL') })
              child.stdin.end()
              await Promise.all([taskkill, exited])
              return
            }
            child.stdin.end()
            signalGroup(child, 'SIGTERM')
            if (!done) {
              const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), 800)
              await exited
              clearTimeout(timer)
            }
            signalGroup(child, 'SIGKILL')
          },
        })
      })
    })
  },
}

const toolNames = new Set(tools.map(tool => tool.name))

function isEditorApproval(params, known) {
  if (!params?._meta?.is_mcp_tool_approval) return false
  const call = known.get(params.toolCall?.toolCallId) ?? params.toolCall
  const input = call?.rawInput
  return input?.server === serverName && toolNames.has(input?.tool) ||
    input?.serverName === serverName ||
    [...toolNames].some(name => call?.name === `mcp__${serverName}__${name}` ||
      call?.title === `mcp.${serverName}.${name}`)
}

const editorToolNames = tools.map(tool => `mcp__${serverName}__${tool.name}`)

function isClaudeEditorApproval(params, known) {
  const request = params?.toolCall
  const reported = known.get(request?.toolCallId)
  const toolName = request?._meta?.claudeCode?.toolName ?? reported?._meta?.claudeCode?.toolName
  return editorToolNames.includes(toolName)
}

function claudeSessionOptions() {
  return {
    claudeCode: {
      options: { persistSession: false, tools: [], settingSources: [], strictMcpConfig: true,
        allowedTools: editorToolNames, permissionMode: 'default', allowDangerouslySkipPermissions: false },
    },
  }
}

function openCodeEnvironment(env, cwd) {
  const { OPENCODE_CONFIG, ...base } = env
  return {
    ...base,
    XDG_CONFIG_HOME: cwd,
    OPENCODE_CONFIG_DIR: cwd,
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      permission: { '*': 'deny' },
      agent: { build: { permission: { '*': 'deny' } }, plan: { permission: { '*': 'deny' } } },
    }),
  }
}

export function connectCodex(options) {
  return connectAgent({ ...options, agentId: 'codex' })
}

export async function connectAgent({ agentId = 'codex', callTool, onUpdate, onDisconnect, mayApprove, signal, auth }) {
  signal?.throwIfAborted()
  const backend = resolveBackend(agentId)
  const { adapter, args, cli, nativeCli, editorTools } = backend
  const label = agentOptions.find(agent => agent.id === agentId).label
  const sanitizeError = redactKey(auth?.key)
  const cwd = mkdtempSync(join(tmpdir(), 'newapp4-note-agent-'))
  const known = new Map()
  let mcp, acp, closed, ready = false
  const watchedSpawner = {
    async spawn(...args) {
      const proc = await spawner.spawn(...args)
      void proc.exited.then(() => { if (ready && !closed) onDisconnect?.() })
      return proc
    },
  }
  function close() {
    closed ??= (async () => {
      mcp?.close()
      await acp?.close()
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
    })()
    return closed
  }
  try {
    let env = agentEnvironment(agentId, backend.env, auth, cwd)
    if (agentId === 'codex') env = await codexEnvironment(cli, nativeCli, env, auth)
    signal?.throwIfAborted()
    if (editorTools) mcp = await openMcp(callTool)
    if (agentId === 'pi') {
      env = { ...env, ...preparePiEditor(cwd, cli, mcp.declaration, tools, env) }
    }
    if (agentId === 'claude-code') env = claudeEnvironment(env, nativeCli)
    if (agentId === 'opencode') env = openCodeEnvironment(env, cwd)
    signal?.throwIfAborted()
    acp = await AcpClient.spawn({ spawner: watchedSpawner, command: adapter, args, cwd, env })
    acp.handleRequests(async (method, params) => {
      if (method !== 'session/request_permission') throw new MethodNotFound('仅支持正文编辑工具')
      const permitted = agentId === 'claude-code' ? isClaudeEditorApproval(params, known) :
        agentId === 'codex' && isEditorApproval(params, known)
      const allow = mayApprove?.(params?.sessionId) && permitted &&
        params.options?.find(option => option.kind === 'allow_once')
      return { outcome: allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' } }
    })
    const sessionOptions = createSessionOptions(acp, agentId)
    acp.onUpdate((update, sessionId) => {
      if (update.sessionUpdate === 'config_option_update') sessionOptions.update(sessionId, update)
      if (update.sessionUpdate === 'tool_call') known.set(update.toolCallId, update)
      onUpdate(update, sessionId)
    })
    const abort = () => { void close() }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      signal?.throwIfAborted()
      const hello = await acp.initialize()
      if (agentId === 'codex' && auth?.mode === 'api-key' && hello.authMethods?.some(method => method?.id === 'api-key')) {
        await acp.request('authenticate', { methodId: 'api-key' })
      }
      if (editorTools && agentId !== 'pi' && !hello.agentCapabilities?.mcpCapabilities?.http) {
        throw new Error(`当前 ${label} 桥接版本不支持 HTTP MCP。请升级后重试。`)
      }
    } finally {
      signal?.removeEventListener('abort', abort)
    }
    ready = true
    return {
      capabilities: { editorTools },
      models: sessionOptions.models,
      setModel: (sessionId, id) => sessionOptions.setModel(sessionId, id).catch(sanitizeError),
      setEffort: (sessionId, id) => sessionOptions.setEffort(sessionId, id).catch(sanitizeError),
      async newSession() {
        const mcpServers = editorTools && agentId !== 'pi' ? [mcp.declaration] : []
        const session = await acp.request('session/new', {
          cwd, mcpServers, ...(agentId === 'claude-code' ? { _meta: claudeSessionOptions() } : {}),
        }, 45_000).catch(sanitizeError)
        if (typeof session?.sessionId !== 'string' || !session.sessionId) {
          throw new Error(`${label} 没有返回有效的会话。`)
        }
        sessionOptions.add(session)
        if (agentId === 'codex') {
          const config = session.configOptions?.find(option => option.id === 'mode')
          const mode = config?.currentValue ?? session.modes?.currentModeId
          if (mode !== 'read-only') {
            await acp.request('session/set_mode', { sessionId: session.sessionId, modeId: 'read-only' }).catch(sanitizeError)
          }
        }
        return session.sessionId
      },
      prompt(sessionId, text) {
        known.clear()
        return acp.requestUnbounded('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }).catch(sanitizeError)
      },
      cancel(sessionId) { acp.notify('session/cancel', { sessionId }) },
      close,
    }
  } catch (error) {
    await close()
    return sanitizeError(error)
  }
}
