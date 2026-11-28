import { randomUUID } from 'node:crypto';

export const editorEndpoint = '/mcp/editor';
const serverName = 'pmaster_note_editor';
const toolName = 'replace_range';
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26'];
const tool = {
  name: toolName,
  description: 'Apply a replacement to the PMaster Markdown range provided in the current prompt. Send raw Markdown for that range only. A cursor range inserts your text. An empty replacement deletes a non-empty range.',
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['text'],
    properties: { text: { type: 'string', maxLength: 160000 } },
  },
};

// The editor stays in PMaster. This transport only holds the current prompt's scoped write request.
export function createEditorTool(origin) {
  const token = randomUUID();
  let deliver;
  let pending;

  function end() {
    deliver = undefined;
    pending?.finish('编辑已取消，或面板连接已断开。');
  }

  function replace(text) {
    if (!deliver) throw new Error('本轮没有授权的编辑范围，或已提交过修改。');
    const send = deliver;
    deliver = undefined;
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => finish('等待编辑器确认超时，请检查当前笔记。'), 15_000);
      function finish(error) {
        clearTimeout(timer);
        pending = undefined;
        if (error) reject(new Error(error));
        else resolve({ applied: true });
      }
      pending = { id, finish };
      if (!send({ t: 'editor_replace', id, text })) finish('没有连接到 PMaster 插件面板。');
    });
  }

  async function rpc(frame) {
    if (frame.jsonrpc !== '2.0' || typeof frame.method !== 'string') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    if (frame.id === undefined) return null;
    const reply = { jsonrpc: '2.0', id: frame.id };
    const { params } = frame;
    switch (frame.method) {
      case 'initialize':
        return { ...reply, result: {
          protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
          capabilities: { tools: {} }, serverInfo: { name: serverName, version: '0.1.0' },
        } };
      case 'ping': return { ...reply, result: {} };
      case 'tools/list': return { ...reply, result: { tools: [tool] } };
      case 'tools/call': {
        const args = params?.arguments;
        let result;
        try {
          if (params?.name !== toolName || typeof args?.text !== 'string' ||
              args.text.length > 160_000 || Object.keys(args).length !== 1) {
            throw new Error('替换参数无效或正文过长。');
          }
          result = { content: [{ type: 'text', text: JSON.stringify(await replace(args.text)) }] };
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: error.message }] };
        }
        return { ...reply, result };
      }
      default: return { ...reply, error: { code: -32601, message: 'Method not found' } };
    }
  }

  return {
    token,
    rpc,
    declaration: {
      name: serverName, type: 'http', url: origin + editorEndpoint,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    },
    begin(send) { deliver = send; },
    end,
    respond(id, error) {
      if (pending?.id === id) pending.finish(error);
    },
    mayApprove({ backend, name, title, input, isMcp }) {
      if (!deliver) return false;
      const qualifiedName = `mcp__${serverName}__${toolName}`;
      if (backend === 'claude-code') return name === qualifiedName;
      return backend === 'codex' && isMcp && (name === qualifiedName ||
        title === `mcp.${serverName}.${toolName}` ||
        ((input?.server === serverName || input?.serverName === serverName) &&
         (input?.tool === toolName || input?.toolName === toolName)));
    },
  };
}
