import { randomUUID, timingSafeEqual } from 'crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import * as path from 'path'
import type { Middleware } from 'koa'
import bodyParser from 'koa-body'

type BridgeEvent =
  | { type: 'update', update: unknown, sessionId?: string }
  | { type: 'tool', id: string, name: string, args: unknown }
  | { type: 'promptComplete', sessionId: string }
  | { type: 'disconnect' }

interface SessionOption {
  id: string
  label: string
  description?: string
}

interface SessionOptionsCatalog {
  options: SessionOption[]
  currentModelId: string | null
  defaultModelId?: string
  efforts: SessionOption[]
  currentEffortId: string | null
  defaultEffortId?: string
}

interface CodexTransport {
  capabilities?: { editorTools: boolean }
  newSession(): Promise<string>
  models?(sessionId: string): SessionOptionsCatalog
  setModel?(sessionId: string, modelId: string): Promise<SessionOptionsCatalog>
  setEffort?(sessionId: string, effortId: string): Promise<SessionOptionsCatalog>
  prompt(sessionId: string, text: string): Promise<unknown>
  cancel(sessionId: string): void
  close(): Promise<void>
}

interface AgentAuth {
  mode: 'subscription' | 'api-key'
  key?: string
}

interface ConnectOptions {
  agentId?: string
  auth?: AgentAuth
  callTool: (name: string, args: unknown) => Promise<unknown>
  onUpdate: (update: unknown, sessionId?: string) => void
  onDisconnect: () => void
  mayApprove: (sessionId: string) => boolean
  signal: AbortSignal
}

interface SkillsStore {
  dispatch(method: string, body: Record<string, unknown>): Promise<unknown>
}

interface PanelSettings {
  backend: string
}

interface PanelSettingsStore {
  get(): Promise<PanelSettings>
  set(patch: unknown): Promise<PanelSettings>
  reset(): Promise<PanelSettings>
  getBackgroundImage(): Promise<string | null>
  setBackgroundImage(value: unknown): Promise<void>
  hasApiKey(agentId: string): Promise<boolean>
  setApiKey(agentId: string, value: unknown): Promise<void>
  authOptions(agentId: string): Promise<AgentAuth | undefined>
}

interface CodexRuntime {
  EditorError: new (code: string, message: string) => Error
  connectCodex(options: ConnectOptions): Promise<CodexTransport>
  connectAgent?(options: ConnectOptions): Promise<CodexTransport>
  findAgentOption?(id: unknown): { id: string } | undefined
  detectAgents?(): unknown
  createSkillsStore?(directory: string): SkillsStore
  createPanelSettingsStore?(directory: string): PanelSettingsStore
}

interface ToolReply {
  resolve(value: unknown): void
  reject(reason: Error): void
}

interface Connection {
  id: string
  editorError: CodexRuntime['EditorError']
  abort: AbortController
  opening?: Promise<CodexTransport>
  closing?: Promise<void>
  disconnected: boolean
  drainPoll?: () => void
  lease?: NodeJS.Timeout
  events: BridgeEvent[]
  tools: Map<string, ToolReply>
  sessions: Set<string>
  preparingSession: boolean
  editorTools: boolean
  turn?: { sessionId: string, cancelled: boolean }
}

class BridgeError extends Error {
  constructor (readonly code: string, message: string, readonly status = 400) {
    super(message)
  }
}

const unavailable = () => new BridgeError('disconnected', 'Agent 连接已断开，请重试。', 409)
const busy = () => new BridgeError('busy', 'Agent 当前有一个操作正在进行。', 409)

function loadBundledRuntime (): CodexRuntime {
  // Loaded only after the user requests a Codex connection.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require(path.join(__dirname, '../newapp3-codex-runtime.cjs'))
}

function readString (body: Record<string, unknown>, key: string) {
  const value = body[key]
  if (typeof value !== 'string' || !value) {
    throw new BridgeError('invalid_request', 'Agent 请求参数无效。')
  }
  return value
}

export function createCodexBridge (token: string, loadRuntime = loadBundledRuntime, panelDirectory?: string) {
  const expectedToken = Buffer.from(token)
  const parseBody = bodyParser({ jsonLimit: '8mb', multipart: false, urlencoded: false, text: false })
  let current: Connection | undefined
  let lastClose: Promise<void> | undefined
  let quitting = false
  let skills: SkillsStore | undefined
  let panelSettings: PanelSettingsStore | undefined
  const catalogChecks = new Map<string, AbortController>()
  const preferenceFile = panelDirectory && path.join(panelDirectory, 'preferred-agent')

  function readAgent (runtime: CodexRuntime, value: unknown): string {
    if (typeof value === 'string' && (value === 'codex' || runtime.findAgentOption?.(value))) return value
    throw new BridgeError('invalid_agent', '未知的 Agent。')
  }

  function settingsStore (runtime = loadRuntime()): PanelSettingsStore {
    if (!panelDirectory || !runtime.createPanelSettingsStore) {
      throw new BridgeError('unavailable', 'Agent 设置尚未就绪。', 503)
    }
    panelSettings ??= runtime.createPanelSettingsStore(panelDirectory)
    return panelSettings
  }

  function savedAuth (runtime: CodexRuntime, agentId: string) {
    return panelDirectory && runtime.createPanelSettingsStore
      ? settingsStore(runtime).authOptions(agentId)
      : undefined
  }

  async function agentPreference (value?: unknown) {
    const runtime = loadRuntime()
    if (panelDirectory && runtime.createPanelSettingsStore) {
      const store = settingsStore(runtime)
      const settings = value === undefined ? await store.get() : await store.set({ backend: readAgent(runtime, value) })
      return { agentId: settings.backend }
    }
    if (value === undefined) {
      const saved = preferenceFile && await readFile(preferenceFile, 'utf8').catch(() => undefined)
      return { agentId: runtime.findAgentOption?.(saved?.trim())?.id ?? 'codex' }
    }
    const agentId = readAgent(runtime, value)
    if (!panelDirectory || !preferenceFile) throw new BridgeError('unavailable', 'Agent 设置尚未就绪。', 503)
    await mkdir(panelDirectory, { recursive: true, mode: 0o700 })
    const temporary = path.join(panelDirectory, `agent-${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, `${agentId}\n`, { flag: 'wx', mode: 0o600 })
      await rename(temporary, preferenceFile)
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
    }
    return { agentId }
  }

  async function agentCatalog (signal: AbortSignal, value: unknown) {
    if (quitting || signal.aborted) throw unavailable()
    const runtime = loadRuntime()
    const agentId = readAgent(runtime, value)
    if (catalogChecks.has(agentId)) throw busy()

    const check = new AbortController()
    const stop = () => check.abort()
    signal.addEventListener('abort', stop, { once: true })
    catalogChecks.set(agentId, check)
    let transport: CodexTransport | undefined
    const close = () => { void transport?.close().catch(() => {}) }
    check.signal.addEventListener('abort', close, { once: true })
    try {
      const auth = await savedAuth(runtime, agentId)
      check.signal.throwIfAborted()
      const open = runtime.connectAgent ?? runtime.connectCodex
      transport = await open({
        agentId, auth, signal: check.signal,
        onUpdate () {},
        onDisconnect: stop,
        mayApprove: () => false,
        async callTool () { throw new runtime.EditorError('task_inactive', '读取 Agent 选项时不开放笔记访问。') },
      })
      check.signal.throwIfAborted()
      const sessionId = await transport.newSession()
      check.signal.throwIfAborted()
      if (!transport.models) throw new BridgeError('unsupported', '当前 Agent 不提供会话选项。')
      return transport.models(sessionId)
    } finally {
      await transport?.close().catch(() => {})
      check.signal.removeEventListener('abort', close)
      signal.removeEventListener('abort', stop)
      catalogChecks.delete(agentId)
    }
  }

  function rejectTools (connection: Connection) {
    for (const tool of connection.tools.values()) {
      tool.reject(new connection.editorError('task_inactive', '笔记编辑任务已结束。'))
    }
    connection.tools.clear()
  }

  function release (connection: Connection, notify: boolean) {
    if (!notify && current === connection) current = undefined
    if (connection.closing) return connection.closing

    connection.disconnected = true
    connection.turn = undefined
    clearTimeout(connection.lease)
    connection.abort.abort()
    rejectTools(connection)
    connection.events = notify ? [{ type: 'disconnect' }] : []
    connection.drainPoll?.()
    connection.closing = Promise.resolve(connection.opening)
      .then(transport => transport?.close())
      .catch(() => {})
    lastClose = connection.closing
    return connection.closing
  }

  function renewLease (connection: Connection) {
    clearTimeout(connection.lease)
    connection.lease = setTimeout(() => { void release(connection, false) }, 75_000)
    connection.lease.unref()
  }

  function enqueue (connection: Connection, event: BridgeEvent) {
    if (connection.disconnected) return
    if (connection.events.length >= 1024) {
      void release(connection, true)
      return
    }
    connection.events.push(event)
    connection.drainPoll?.()
  }

  async function connect (signal: AbortSignal, requestedAgent?: unknown) {
    if (quitting) throw unavailable()
    if (current && !current.disconnected) throw busy()
    if (current) await release(current, false)
    await lastClose
    if (quitting || signal.aborted) throw unavailable()
    if (current) throw busy()

    const runtime = loadRuntime()
    const agentId = readAgent(runtime, requestedAgent === undefined ? 'codex' : requestedAgent)
    const open = runtime.connectAgent ?? runtime.connectCodex
    const connection: Connection = {
      id: randomUUID(), editorError: runtime.EditorError, abort: new AbortController(), disconnected: false,
      events: [], tools: new Map(), sessions: new Set(), preparingSession: false, editorTools: true,
    }
    current = connection
    renewLease(connection)
    const abandon = () => { void release(connection, false) }
    signal.addEventListener('abort', abandon, { once: true })
    connection.opening = Promise.resolve().then(async () => open({
      agentId,
      auth: await savedAuth(runtime, agentId),
      signal: connection.abort.signal,
      onUpdate: (update, sessionId) => {
        if (sessionId === connection.turn?.sessionId && connection.turn && !connection.turn.cancelled) {
          enqueue(connection, { type: 'update', update, sessionId })
        }
      },
      onDisconnect: () => { void release(connection, true) },
      mayApprove: sessionId => !!connection.turn && !connection.turn.cancelled && connection.turn.sessionId === sessionId,
      async callTool (name, args) {
        if (!connection.editorTools || connection.disconnected || !connection.turn || connection.turn.cancelled) {
          throw new runtime.EditorError('task_inactive', '笔记编辑任务未开放。')
        }
        const id = randomUUID()
        const result = new Promise<unknown>((resolve, reject) => {
          connection.tools.set(id, { resolve, reject })
        })
        enqueue(connection, { type: 'tool', id, name, args })
        const timer = setTimeout(() => {
          const tool = connection.tools.get(id)
          if (tool) {
            connection.tools.delete(id)
            tool.reject(new runtime.EditorError('editor_timeout', '等待笔记编辑器响应超时。'))
          }
        }, 65_000)
        timer.unref()
        try {
          return await result
        } finally {
          clearTimeout(timer)
        }
      },
    }))
    try {
      const transport = await connection.opening
      if (connection.disconnected) throw unavailable()
      connection.editorTools = transport.capabilities?.editorTools !== false
      return { connectionId: connection.id, capabilities: { editorTools: connection.editorTools } }
    } catch (error) {
      await release(connection, false)
      throw error
    } finally {
      signal.removeEventListener('abort', abandon)
    }
  }

  async function poll (connection: Connection, signal: AbortSignal) {
    if (connection.drainPoll) throw busy()
    if (!connection.events.length && !connection.disconnected && !signal.aborted) {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', finish)
          connection.drainPoll = undefined
          resolve()
        }
        const timer = setTimeout(finish, 10_000)
        timer.unref()
        connection.drainPoll = finish
        signal.addEventListener('abort', finish, { once: true })
      })
    }
    if (signal.aborted) return { events: [] }
    const events = connection.events.splice(0, 64)
    if (connection.disconnected) void release(connection, false)
    return { events }
  }

  function getSessionId (connection: Connection, body: Record<string, unknown>) {
    const sessionId = readString(body, 'sessionId')
    if (!connection.sessions.has(sessionId)) {
      throw new BridgeError('invalid_session', '找不到这个 Agent 对话。', 409)
    }
    return sessionId
  }

  async function dispatch (body: Record<string, unknown>, signal: AbortSignal) {
    const method = readString(body, 'method')
    if (method === 'connect') return await connect(signal, body.agentId)
    if (method === 'detectAgents') return await loadRuntime().detectAgents?.()
    if (method === 'getAgentPreference') return await agentPreference()
    if (method === 'setAgentPreference') return await agentPreference(readString(body, 'agentId'))
    if (method === 'getPanelSettings') return await settingsStore().get()
    if (method === 'setPanelSettings') return await settingsStore().set(body.patch)
    if (method === 'resetPanelSettings') return await settingsStore().reset()
    if (method === 'getPanelBackgroundImage') return await settingsStore().getBackgroundImage()
    if (method === 'setPanelBackgroundImage') return await settingsStore().setBackgroundImage(body.dataUrl)
    if (method === 'hasAgentApiKey') return await settingsStore().hasApiKey(readString(body, 'agentId'))
    if (method === 'setAgentApiKey') {
      await settingsStore().setApiKey(readString(body, 'agentId'), body.key)
      return null
    }
    if (method === 'getAgentCatalog') return await agentCatalog(signal, readString(body, 'agentId'))
    if (method.startsWith('skills')) {
      const runtime = loadRuntime()
      if (!panelDirectory || !runtime.createSkillsStore) {
        throw new BridgeError('unavailable', '技能库尚未就绪。', 503)
      }
      skills ??= runtime.createSkillsStore(panelDirectory)
      return await skills.dispatch(method, body)
    }
    const connection = current
    const connectionId = readString(body, 'connectionId')
    if (method === 'close' && (!connection || connection.id !== connectionId)) return null
    if (!connection || connection.id !== connectionId) throw unavailable()

    if (method === 'close') {
      await release(connection, false)
      return null
    }
    if (method === 'poll') {
      if (!connection.disconnected) renewLease(connection)
      return await poll(connection, signal)
    }
    if (connection.disconnected) throw unavailable()
    renewLease(connection)
    const runtime = await connection.opening
    if (!runtime || connection.disconnected) throw unavailable()
    switch (method) {
      case 'newSession': {
        if (connection.preparingSession || connection.turn) throw busy()
        connection.preparingSession = true
        try {
          const sessionId = await runtime.newSession()
          if (connection.disconnected) throw unavailable()
          connection.sessions.add(sessionId)
          return sessionId
        } finally {
          connection.preparingSession = false
        }
      }
      case 'models': {
        const sessionId = getSessionId(connection, body)
        if (!runtime.models) throw new BridgeError('unsupported', '当前 Agent 不提供会话选项。')
        if (connection.preparingSession || connection.turn) throw busy()
        return runtime.models(sessionId)
      }
      case 'setModel':
      case 'setEffort': {
        const sessionId = getSessionId(connection, body)
        const selectingModel = method === 'setModel'
        const optionId = readString(body, selectingModel ? 'modelId' : 'effortId')
        const selectOption = runtime[method]
        if (!selectOption) {
          const message = selectingModel ? '当前 Agent 不提供模型选择。' : '当前 Agent 不提供推理强度选择。'
          throw new BridgeError('unsupported', message)
        }
        if (connection.preparingSession || connection.turn) throw busy()
        connection.preparingSession = true
        try {
          const catalog = await selectOption.call(runtime, sessionId, optionId)
          if (connection.disconnected) throw unavailable()
          return catalog
        } finally {
          connection.preparingSession = false
        }
      }
      case 'prompt': {
        const sessionId = getSessionId(connection, body)
        const message = readString(body, 'text')
        if (connection.preparingSession || connection.turn) throw busy()
        connection.turn = { sessionId, cancelled: false }
        try {
          const value = await runtime.prompt(sessionId, message)
          enqueue(connection, { type: 'promptComplete', sessionId })
          return value
        } finally {
          connection.turn = undefined
          rejectTools(connection)
        }
      }
      case 'cancel': {
        const sessionId = readString(body, 'sessionId')
        if (connection.turn?.sessionId === sessionId && !connection.turn.cancelled) {
          connection.turn.cancelled = true
          rejectTools(connection)
          runtime.cancel(sessionId)
        }
        return null
      }
      case 'toolResult': {
        const id = readString(body, 'id')
        const tool = connection.tools.get(id)
        if (!tool) return null
        let failure: Error | undefined
        if (body.error !== undefined) {
          const error = body.error
          if (!error || typeof error !== 'object' || Array.isArray(error)) {
            throw new BridgeError('invalid_request', '正文工具结果无效。')
          }
          const info = error as Record<string, unknown>
          failure = new connection.editorError(readString(info, 'code'), readString(info, 'message'))
        } else if (!Object.prototype.hasOwnProperty.call(body, 'result')) {
          throw new BridgeError('invalid_request', '正文工具结果无效。')
        }
        connection.tools.delete(id)
        if (failure) tool.reject(failure)
        else tool.resolve(body.result)
        return null
      }
      default: throw new BridgeError('invalid_method', 'Agent 操作无效。')
    }
  }

  const handle: Middleware = async (ctx) => {
    ctx.set('Cache-Control', 'no-store')
    const supplied = Buffer.from(ctx.get('X-NewApp3-Codex'))
    if (!expectedToken.length || supplied.length !== expectedToken.length || !timingSafeEqual(supplied, expectedToken)) {
      ctx.status = 403
      ctx.body = { error: { code: 'forbidden', message: '无法验证 Agent 请求。' } }
      return
    }

    const abort = new AbortController()
    const interrupted = () => { if (!ctx.res.writableFinished) abort.abort() }
    ctx.res.once('close', interrupted)
    try {
      if (ctx.method !== 'POST') {
        ctx.set('Allow', 'POST')
        throw new BridgeError('invalid_method', '仅支持 POST 请求。', 405)
      }
      if (!ctx.is('application/json')) {
        throw new BridgeError('invalid_type', 'Agent 请求需要 JSON。', 415)
      }
      await parseBody(ctx, async () => {})
      const body: unknown = ctx.request.body
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new BridgeError('invalid_request', 'Agent 请求参数无效。')
      }
      const value = await dispatch(body as Record<string, unknown>, abort.signal)
      ctx.body = { result: value ?? null }
    } catch (error) {
      if (error instanceof BridgeError) {
        ctx.status = error.status
        ctx.body = { error: { code: error.code, message: error.message } }
      } else {
        const parseStatus = (error as { status?: number })?.status
        ctx.status = parseStatus === 413 ? 413 : 400
        const message = parseStatus
          ? '无法读取 Agent 请求。'
          : (error instanceof Error ? error.message : 'Agent 连接失败，请重试。')
        ctx.body = { error: { code: parseStatus ? 'invalid_request' : 'runtime_error', message } }
      }
    } finally {
      ctx.res.removeListener('close', interrupted)
    }
  }

  return {
    handle,
    async shutdown () {
      quitting = true
      for (const check of catalogChecks.values()) check.abort()
      if (current) await release(current, false)
      await lastClose
    },
  }
}
