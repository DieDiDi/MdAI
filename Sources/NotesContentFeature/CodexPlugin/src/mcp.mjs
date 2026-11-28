import { randomBytes } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'
import { EditorError } from './editor.mjs'

export const serverName = 'yank_note_editor'
const taskId = { type: 'string', description: 'The task ID provided with the latest prompt.' }
const integer = { type: 'integer' }
const edit = {
  type: 'object', additionalProperties: false, required: ['start', 'end', 'expected', 'text'],
  properties: { start: integer, end: integer, expected: { type: 'string' }, text: { type: 'string' } },
}

function tool(name, description, fields = {}, required = [], readOnlyHint = true) {
  return {
    name, description, annotations: { readOnlyHint },
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { taskId, ...fields }, required: ['taskId', ...required],
    },
  }
}

export const tools = [
  tool('get_editor_context', 'Read the bound note, revision, selection and writable UTF-16 range.'),
  tool('read_document', 'Read unsaved editor text by 1-based lines. Add each result offset to its local UTF-16 offsets.',
    { startLine: integer, endLine: integer }),
  tool('apply_edits', 'Commit an atomic Monaco edit. Use nonoverlapping UTF-16 offsets, the exact expected text, and a unique operation ID. An insertion has equal start and end.',
    { operationId: { type: 'string' }, revision: integer, edits: { type: 'array', items: edit, minItems: 1, maxItems: 200 } },
    ['operationId', 'revision', 'edits'], false),
]

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const toolResult = (value, isError = false) => ({
  isError, content: [{ type: 'text', text: JSON.stringify(value) }],
})

function makeTransport(dispatch) {
  const token = randomBytes(32).toString('hex')
  const path = '/mcp'
  let host
  const server = createServer(async (req, res) => {
    if (req.headers.host !== host || req.headers.origin || req.url !== path ||
        req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end()
      return
    }
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      res.writeHead(415).end()
      return
    }
    const chunks = []
    let size = 0
    let frame
    try {
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1_048_576) {
          res.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      frame = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      res.writeHead(400).end()
      return
    }
    if (frame?.jsonrpc !== '2.0' || typeof frame.method !== 'string') {
      res.writeHead(400).end()
      return
    }
    if (frame.id === undefined) {
      res.writeHead(202).end()
      return
    }
    const reply = { jsonrpc: '2.0', id: frame.id }
    switch (frame.method) {
      case 'initialize': {
        const version = frame.params?.protocolVersion
        reply.result = {
          protocolVersion: versions.includes(version) ? version : versions[0],
          capabilities: { tools: {} }, serverInfo: { name: serverName, version: '0.1.0' },
        }
        break
      }
      case 'ping':
        reply.result = {}
        break
      case 'tools/list':
        reply.result = { tools }
        break
      case 'tools/call': {
        const { name, arguments: args } = frame.params ?? {}
        try {
          if (!tools.some(tool => tool.name === name) || !args || typeof args !== 'object' || Array.isArray(args)) {
            throw new EditorError('invalid_tool', '正文工具或参数无效。')
          }
          reply.result = toolResult(await dispatch(name, args))
        } catch (error) {
          reply.result = toolResult({
            code: error instanceof EditorError ? error.code : 'editor_error',
            message: error instanceof EditorError ? error.message : '编辑器调用失败。',
          }, true)
        }
        break
      }
      default:
        reply.error = { code: -32601, message: 'Method not found' }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
  })
  server.requestTimeout = 15_000
  return { server, token, path, setHost: value => { host = value } }
}

export async function openMcp(dispatch) {
  const { server, token, path, setHost } = makeTransport(dispatch)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = `127.0.0.1:${server.address().port}`
  setHost(host)
  return {
    declaration: { name: serverName, type: 'http', url: `http://${host}${path}`,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }] },
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
