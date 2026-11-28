const endpoint = '/api/newapp3-codex'

async function request(token, method, fields = {}, options = {}) {
  const response = await window.fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-NewApp3-Codex': token },
    body: JSON.stringify({ method, ...fields }),
    signal: options.signal,
    keepalive: options.keepalive,
  })
  let message
  try {
    message = await response.json()
  } catch {
    throw new Error(`无法连接笔记中的 Agent 服务（HTTP ${response.status}）。`)
  }
  if (!response.ok || message?.error) {
    const error = new Error(message?.error?.message || `Agent 服务请求失败（HTTP ${response.status}）。`)
    if (typeof message?.error?.code === 'string') error.code = message.error.code
    throw error
  }
  return message?.result
}

function panelToken() {
  const token = window.__newApp3CodexToken
  if (typeof token !== 'string' || !token) throw new Error('笔记中的 Agent 服务尚未就绪。')
  return token
}

export async function requestSidePanel(method, fields, options) {
  return request(panelToken(), method, fields, options)
}

export async function connectAgent({ agentId, callTool, onUpdate, onDisconnect, signal }) {
  const token = panelToken()
  signal?.throwIfAborted()
  // If the turn is stopped during bootstrap, wait for its connection ID so even
  // a connection that was established after Stop can be explicitly released.
  const connected = await request(token, 'connect', agentId ? { agentId } : {})
  const connectionId = connected?.connectionId
  if (typeof connectionId !== 'string' || !connectionId) throw new Error('Agent 服务没有返回有效的连接。')

  const polling = new AbortController()
  const call = (method, fields, options) => request(token, method, { connectionId, ...fields }, options)
  const promptCompletions = new Map()
  let closing

  function close() {
    if (closing) return closing
    window.removeEventListener('pagehide', pageHidden)
    polling.abort()
    for (const complete of promptCompletions.values()) complete(false)
    closing = call('close', {}, { keepalive: true }).catch(() => {})
    return closing
  }

  function pageHidden() { void close() }

  function disconnect() {
    if (closing) return
    void close()
    onDisconnect?.()
  }

  async function replyToTool({ id, name, args }) {
    if (closing) return
    let reply
    try {
      reply = { id, result: await callTool(name, args) }
    } catch (error) {
      reply = { id, error: {
        code: typeof error?.code === 'string' ? error.code : 'editor_error',
        message: error?.message || '编辑器调用失败。',
      } }
    }
    if (!closing) await call('toolResult', reply)
  }

  async function poll() {
    while (!closing) {
      const events = (await call('poll', {}, { signal: polling.signal }))?.events
      if (!Array.isArray(events)) throw new Error('Agent 服务返回了无法读取的事件。')
      for (const event of events) {
        if (closing) return
        if (event.type === 'update') onUpdate(event.update, event.sessionId)
        if (event.type === 'tool') void replyToTool(event).catch(disconnect)
        if (event.type === 'promptComplete') promptCompletions.get(event.sessionId)?.(true)
        if (event.type === 'disconnect') {
          disconnect()
          return
        }
      }
    }
  }

  if (signal?.aborted) {
    await close()
    signal.throwIfAborted()
  }
  window.addEventListener('pagehide', pageHidden, { once: true })
  void poll().catch(disconnect)
  return {
    capabilities: { editorTools: connected.capabilities?.editorTools !== false },
    newSession: () => call('newSession'),
    models: sessionId => call('models', { sessionId }),
    setModel: (sessionId, modelId) => call('setModel', { sessionId, modelId }),
    setEffort: (sessionId, effortId) => call('setEffort', { sessionId, effortId }),
    async prompt(sessionId, text) {
      // Poll and prompt use separate requests. Deliver the final queued update
      // before the controller marks this turn finished and clears its target.
      const complete = new Promise(resolve => promptCompletions.set(sessionId, resolve))
      try {
        const result = await call('prompt', { sessionId, text })
        if (!await complete) throw new Error('Agent 连接已断开。')
        return result
      } finally {
        promptCompletions.delete(sessionId)
      }
    },
    cancel(sessionId) { void call('cancel', { sessionId }).catch(disconnect) },
    close,
  }
}

export const connectCodex = connectAgent
