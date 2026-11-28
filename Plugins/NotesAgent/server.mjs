import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEditorTool, editorEndpoint } from './runtime/editor-tools.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const address = '127.0.0.1';
const backends = new Set(['codex', 'claude-code', 'pi', 'opencode', 'custom']);
const staticFiles = new Map([
  ['/', ['web/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['web/styles.css', 'text/css; charset=utf-8']],
  ['/bundle.js', ['dist/bundle.js', 'text/javascript; charset=utf-8']],
  ['/logo.svg', ['vendor/zotero-agent/logo.svg', 'image/svg+xml']],
]);
const bodyLimit = 10 * 1024 * 1024;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, '请求必须使用 JSON。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > bodyLimit) throw new RequestError(413, '请求内容过大。');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  } catch {
    throw new RequestError(400, '无效的 JSON 请求。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError(400, '请求必须是 JSON 对象。');
  }
  return body;
}

function sendJSON(response, value, status = 200) {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function requireBackend(value) {
  if (!backends.has(value)) throw new RequestError(400, '请选择支持的 Agent。');
  return value;
}

function requireText(value, limit, message) {
  if (typeof value !== 'string' || !value || value.length > limit) throw new RequestError(400, message);
  return value;
}

function promptInput(input, supportsImages) {
  const text = requireText(input?.text, 2_000_000, '问题或参考笔记过长。');
  if (!supportsImages || input.images === undefined) return { text };
  if (!Array.isArray(input.images) || input.images.length > 8) {
    throw new RequestError(400, '图片附件过多或格式无效。');
  }
  const images = input.images.map(image => {
    if (!/^(?:image\/(?:png|jpeg|webp|gif))$/.test(image?.mime) || typeof image.data !== 'string' ||
        !/^[a-z0-9+/]+={0,2}$/i.test(image.data)) {
      throw new RequestError(400, '图片附件格式无效。');
    }
    return { mime: image.mime, data: image.data };
  });
  return { text, images };
}

function describeSession(session) {
  return {
    sessionId: session.sessionId,
    backend: session.backend,
    account: session.account,
    supportsImages: session.supportsImages,
    canCompact: session.canCompact,
    supportsEditorEdits: session.supportsEditorEdits === true,
    defaultModel: session.defaultModel(),
    catalog: {
      models: session.models(), modes: session.modes(), efforts: session.efforts(),
      model: session.currentModel(), mode: session.currentMode(), effort: session.currentEffort(),
    },
  };
}

async function readProfile(path) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    throw new Error('笔记 Agent 的本地记录格式有误。');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function getEmbedToken(dataDir) {
  const file = join(dataDir, 'embed-token');
  const token = randomBytes(32).toString('hex');
  try {
    await writeFile(file, token + '\n', { flag: 'wx', mode: 0o600 });
    return token;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = (await readFile(file, 'utf8')).trim();
    if (!/^[a-f0-9]{64}$/.test(existing)) throw new Error('嵌入密钥格式有误。');
    return existing;
  }
}

export async function startNotesAgent({
  port = 43178, dataDir = join(root, '.data'), embed = false, runtime: suppliedRuntime,
  editorTools = false,
} = {}) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const profile = join(dataDir, 'panel-storage.json');
  let profileWrite = Promise.resolve();
  const runtime = suppliedRuntime ??
    (await import('./runtime/index.mjs')).createNotesRuntime({
      dataDir,
      async customAgent() {
        await profileWrite.catch(() => {});
        const settings = (await readProfile(profile)).settings;
        return settings ? JSON.parse(settings)?.customAgent : undefined;
      },
    });
  const embedToken = embed ? await getEmbedToken(dataDir) : null;
  const connections = new Map();
  const editors = new Map();
  let closing = false;

  function touch(connection) {
    clearTimeout(connection.idle);
    if (connection.listeners.size) return;
    connection.idle = setTimeout(() => { void release(connection); }, 45_000);
    connection.idle.unref();
  }

  async function release(connection) {
    if (!connections.delete(connection.id)) return;
    removeEditor(connection.editor);
    clearTimeout(connection.idle);
    connection.off();
    for (const response of connection.listeners) response.end();
    connection.listeners.clear();
    await connection.session.close().catch(() => {});
  }

  function removeEditor(editor) {
    if (!editor) return;
    editors.delete(`Bearer ${editor.token}`);
    editor.end();
  }

  async function startSession(body, response, origin) {
    const opts = {
      backend: requireBackend(body.backend),
      cwd: runtime.workspace,
      brief: requireText(body.brief, 60_000, '会话说明不完整或过长。'),
    };
    for (const name of ['model', 'mode', 'effort', 'resumeSessionId']) {
      if (body[name] !== undefined) opts[name] = requireText(body[name], 2000, '会话设置无效。');
    }
    if (['subscription', 'api-key'].includes(body.auth)) opts.auth = body.auth;
    const editor = editorTools ? createEditorTool(origin) : undefined;
    if (editor) {
      editors.set(`Bearer ${editor.token}`, editor);
      opts.editorMcp = editor.declaration;
      opts.approveEditorTool = editor.mayApprove;
    }
    let session;
    try {
      session = await runtime.start(opts);
    } catch (error) {
      removeEditor(editor);
      throw error;
    }
    if (closing || response.destroyed) {
      removeEditor(editor);
      await session.close();
      return;
    }
    if (!session.supportsEditorEdits) removeEditor(editor);
    const connection = {
      id: randomUUID(), session, sequence: 0, events: [], listeners: new Set(), running: false,
      editor: session.supportsEditorEdits ? editor : undefined,
      off: () => {},
    };
    connection.off = session.on(event => {
      const serial = ++connection.sequence;
      const frame = `id: ${serial}\ndata: ${JSON.stringify(event)}\n\n`;
      connection.events.push({ serial, frame });
      if (connection.events.length > 500) connection.events.shift();
      for (const listener of connection.listeners) listener.write(frame);
    });
    connections.set(connection.id, connection);
    touch(connection);
    sendJSON(response, { connectionId: connection.id, ...describeSession(session) });
  }

  function findConnection(id) {
    const connection = connections.get(id);
    if (!connection) throw new RequestError(404, '此会话连接已经关闭。');
    return connection;
  }

  function attachEvents(request, response, id) {
    const connection = findConnection(id);
    const last = Number(request.headers['last-event-id'] ?? 0);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });
    response.write(': ready\n\n');
    for (const { serial, frame } of connection.events) if (serial > last) response.write(frame);
    connection.listeners.add(response);
    touch(connection);
    const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 15_000);
    heartbeat.unref();
    response.on('close', () => {
      clearInterval(heartbeat);
      connection.listeners.delete(response);
      if (!connection.listeners.size) connection.editor?.end();
      if (connections.has(id)) touch(connection);
    });
  }

  async function agentAction(body) {
    const connection = findConnection(body.connectionId);
    const { session } = connection;
    const args = body.args ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new RequestError(400, '会话操作参数格式无效。');
    }
    touch(connection);
    switch (body.method) {
      case 'close': await release(connection); return null;
      case 'cancel': connection.editor?.end(); await session.cancel(); break;
      case 'editorResult':
        connection.editor?.respond(
          requireText(args.id, 100, '编辑请求标识无效。'),
          args.applied === true ? undefined : (typeof args.error === 'string' && args.error.slice(0, 1000) || '编辑器拒绝了这次修改。'),
        );
        return null;
      case 'permission': session.respondPermission(requireText(args.id, 1000, '权限请求标识无效。'), null); break;
      case 'prompt':
      case 'compact': {
        if (connection.running) throw new RequestError(409, '当前会话正在回复。');
        connection.running = true;
        try {
          if (body.method === 'compact') await session.compact();
          else {
            const input = promptInput(args.input, session.supportsImages);
            if (args.editorEdit === true && connection.editor) {
              connection.editor.begin(event => {
                const listener = [...connection.listeners].at(-1);
                if (!listener || listener.destroyed) return false;
                listener.write(`data: ${JSON.stringify(event)}\n\n`);
                return true;
              });
            }
            await session.prompt(input);
          }
        } finally {
          connection.editor?.end();
          connection.running = false;
        }
        break;
      }
      case 'setModel':
      case 'setMode':
      case 'setEffort':
        if (connection.running) throw new RequestError(409, '请在当前回复完成后调整 Agent。');
        await session[body.method](requireText(args.id, 2000, 'Agent 设置无效。'));
        break;
      default:
        throw new RequestError(400, '未知的会话操作。');
    }
    return describeSession(session);
  }

  function updateProfile(body) {
    const key = requireText(body.key, 160, '无效的笔记 Agent 存储键。');
    if (!/^[a-z0-9][a-z0-9._:/-]*$/i.test(key) || (body.value !== null && typeof body.value !== 'string')) {
      throw new RequestError(400, '无效的笔记 Agent 存储数据。');
    }
    const write = profileWrite.catch(() => {}).then(async () => {
      const state = await readProfile(profile);
      if (body.value === null) delete state[key];
      else Object.defineProperty(state, key, { value: body.value, enumerable: true, configurable: true });
      const temporary = profile + '.tmp';
      await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
      await rename(temporary, profile);
    });
    profileWrite = write;
    return write;
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const localHost = `${address}:${server.address().port}`;
      const origin = `http://${localHost}`;
      if (request.headers.host !== localHost) throw new RequestError(403, '此服务仅用于本机笔记 Agent。');
      const url = new URL(request.url, origin);
      if (url.pathname === editorEndpoint) {
        const editor = editors.get(request.headers.authorization);
        if (!editor || request.headers.origin) throw new RequestError(403, '编辑器工具身份无效。');
        if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }).end(); return; }
        const result = await editor.rpc(await readBody(request));
        if (result === null) { response.writeHead(202).end(); return; }
        return sendJSON(response, result);
      }
      const isEmbed = request.headers.origin === 'null';
      if (isEmbed && embedToken) {
        response.setHeader('Access-Control-Allow-Origin', 'null');
        response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
        response.setHeader('Vary', 'Origin');
        if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
        const authorized = request.headers.authorization === `Bearer ${embedToken}` ||
          (url.pathname === '/api/agent/events' && url.searchParams.get('embed_token') === embedToken);
        if (!authorized) throw new RequestError(403, '笔记 Agent 嵌入密钥无效。');
      } else if (request.headers.origin && request.headers.origin !== origin) {
        throw new RequestError(403, '笔记 Agent 拒绝此来源。');
      } else if (request.headers['sec-fetch-site'] === 'cross-site') {
        throw new RequestError(403, '笔记 Agent 拒绝跨站请求。');
      }
      const { pathname } = url;
      if (request.method === 'GET') {
        if (pathname === '/api/agents') return sendJSON(response, await runtime.detect());
        if (pathname === '/api/workspace') return sendJSON(response, { cwd: runtime.workspace });
        if (pathname === '/api/storage') return sendJSON(response, await readProfile(profile));
        if (pathname === '/api/agent/events') return attachEvents(request, response, url.searchParams.get('connectionId'));
        const asset = staticFiles.get(pathname);
        if (asset) {
          const [file, mime] = asset;
          const data = await readFile(join(root, file));
          if (pathname === '/') {
            response.setHeader('Content-Security-Policy',
              "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
              "connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
          }
          response.writeHead(200, { 'Content-Type': mime });
          response.end(data);
          return;
        }
      }
      if (request.method === 'POST') {
        switch (pathname) {
          case '/api/agent/start': return await startSession(await readBody(request), response, origin);
          case '/api/agent/catalog': {
            const body = await readBody(request);
            return sendJSON(response, await runtime.catalog(requireBackend(body.backend)));
          }
          case '/api/agent/install-bridge': {
            const body = await readBody(request);
            if (body.backend !== 'codex' || Object.keys(body).length !== 1) {
              throw new RequestError(400, '只能安装笔记 Agent 指定的 Codex ACP 桥接。');
            }
            await runtime.installBridge('codex');
            return sendJSON(response, null);
          }
          case '/api/agent/action': return sendJSON(response, await agentAction(await readBody(request)));
          case '/api/storage': {
            await updateProfile(await readBody(request));
            return sendJSON(response, null);
          }
        }
      }
      throw new RequestError(404, '找不到此资源。');
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      const missing = error.code === 'ENOENT';
      sendJSON(response, { error: missing ? '插件界面尚未构建。请执行 npm run build。' : error.message },
        error.status ?? (missing ? 404 : 500));
    }
  });

  await new Promise((resolveListening, reject) => {
    server.once('error', reject);
    server.listen(port, address, resolveListening);
  });
  return {
    url: `http://${address}:${server.address().port}`,
    async close() {
      if (closing) return;
      closing = true;
      await Promise.allSettled([...connections.values()].map(release));
      await runtime.close?.();
      await profileWrite.catch(() => {});
      await new Promise(resolveClosed => server.close(resolveClosed));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parameters = process.argv.slice(2);
  const option = name => parameters.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
  const readyFile = process.env.PMASTER_PLUGIN_READY_FILE;
  const profile = readyFile ? process.env.PMASTER_PLUGIN_DATA_DIR : option('--data-dir');
  if (readyFile && !profile) throw new Error('插件宿主没有提供数据目录。');
  const application = await startNotesAgent({
    port: readyFile ? 0 : Number(option('--port') ?? 43178),
    dataDir: profile ? resolve(profile) : undefined,
    embed: parameters.includes('--embed'),
    editorTools: Boolean(readyFile),
  });
  async function shutdown() {
    if (readyFile) process.stdin.pause();
    await application.close();
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void shutdown());
  if (readyFile) {
    // The host keeps stdin open for the lifetime of the panel, including UI reloads.
    process.stdin.once('end', () => void shutdown());
    process.stdin.resume();
    const pending = readyFile + '.tmp';
    try {
      await writeFile(pending, JSON.stringify({ url: application.url }), { mode: 0o600 });
      await rename(pending, readyFile);
    } catch (error) {
      await shutdown();
      throw error;
    }
  }
  console.log(`笔记 Agent ${application.url}`);
}
