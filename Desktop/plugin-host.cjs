const { dialog, ipcMain, shell, WebContentsView } = require('electron');
const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { promisify } = require('node:util');

const invokeChannel = 'workspace:plugin-request';
const contextChannel = 'workspace:plugin-context';
const requestPermissions = new Map([
  ['getHostInfo', null],
  ['getSettings', 'notes.create'],
  ['chooseDirectory', 'notes.create'],
  ['createNote', 'notes.create'],
  ['getActiveDocument', 'notes.readActive'],
  ['getSelection', 'notes.readSelection'],
  ['replaceSelection', 'notes.replaceSelection'],
]);
const run = promisify(execFile);

function isWithin(directory, file) {
  const relative = path.relative(directory, file);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function builtInPanel(root, folder, id) {
  const directory = path.join(root, folder);
  const manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const slot = { 'notes.sidebar.left': 'left', 'notes.sidebar.right': 'right' }[manifest.slot];
  if (manifest.id !== id || manifest.apiVersion !== 1 || !slot || typeof manifest.name !== 'string' ||
      typeof manifest.entry !== 'string' || !Array.isArray(manifest.permissions)) {
    throw new Error(`${folder} 的内置插件清单无效。`);
  }
  let localEntry;
  let serviceEntry;
  if (manifest.service) {
    serviceEntry = path.resolve(directory, manifest.service.entry ?? '');
    if (manifest.service.runtime !== 'node' || !isWithin(directory, serviceEntry) || !manifest.entry.startsWith('/')) {
      throw new Error(`${manifest.name} 的服务入口无效。`);
    }
  } else {
    localEntry = path.resolve(directory, manifest.entry);
    if (!isWithin(directory, localEntry)) throw new Error(`${manifest.name} 的页面入口无效。`);
  }
  return {
    id, slot, directory, manifest, localEntry, serviceEntry,
    visible: false, status: 'closed', owner: null, view: null, entry: null, service: null,
    partition: `mdai-plugin-${randomUUID()}`,
  };
}

function matchesEntry(entry, url) {
  const target = URL.parse(url);
  return !!entry && !!target && entry.protocol === target.protocol && entry.host === target.host &&
    !target.username && !target.password && entry.pathname === target.pathname && entry.search === target.search;
}

function isLocalDownload(panel, url) {
  const target = URL.parse(url);
  const entry = panel.entry;
  if (!entry || !target) return false;
  if (target.protocol === 'blob:') {
    if (entry.protocol === 'file:') return target.origin === 'null' && target.pathname.startsWith('null/');
    return target.origin === entry.origin;
  }
  if (target.protocol === 'file:' && entry.protocol === 'file:') {
    return isWithin(panel.directory, fileURLToPath(target));
  }
  return entry.protocol === 'http:' && target.origin === entry.origin;
}

function noteTitle(title) {
  if (typeof title !== 'string') throw new Error('请输入文件名。');
  const name = title.trim().replace(/\.md$/i, '').trim();
  if (!name || name === '.' || name === '..' || /[<>:"/\\|?*\u0000-\u001f\u007f]/u.test(name) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) {
    throw new Error('请输入有效的笔记标题。标题不能包含路径分隔符、换行或系统保留名称。');
  }
  return name;
}

function checkedWorkspaceURL(raw) {
  const url = typeof raw === 'string' && URL.parse(raw);
  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('插件服务必须返回本机 HTTP 地址和有效端口。');
  }
  return url;
}

async function stopService(service) {
  if (!service) return;
  if (!service.stopping) service.stopping = (async () => {
    const { child, exited, scratch } = service;
    child.stdin.end();
    const closed = await Promise.race([exited.then(() => true), delay(4_000, false, { ref: false })]);
    if (!closed && child.pid) {
      if (process.platform === 'win32') {
        const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        await run(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2_000 }).catch(() => {
          if (!service.closed) child.kill();
        });
      } else child.kill('SIGKILL');
      await Promise.race([exited, delay(2_000, undefined, { ref: false })]);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  })();
  return service.stopping;
}

function createPluginHost({ window, profile, editor, registerNote, getWorkspace = () => null, onChange, serialize,
  directory = path.join(process.resourcesPath, 'Plugins') }) {
  const panels = new Map([
    builtInPanel(directory, 'NotesAgent', 'notes-agent'),
    builtInPanel(directory, 'NotesScripts', 'notes-scripts'),
  ].map(panel => [panel.id, panel]));
  let boundsBySlot = {};
  let suppressed = false;
  let disposed = false;

  function requirePanel(id) {
    const panel = panels.get(id);
    if (!panel) throw new Error('找不到这个笔记插件。');
    return panel;
  }

  function snapshot() {
    return [...panels.values()].map(({ id, slot, manifest, visible, status, error, busy }) => ({
      id, slot, name: manifest.name, preferredWidth: manifest.preferredWidth,
      visible, status, error, busy: !!busy,
    }));
  }

  function setBounds(nextBounds, hide = false) {
    boundsBySlot = nextBounds;
    suppressed = hide;
    for (const { view, slot, visible } of panels.values()) {
      const bounds = boundsBySlot[slot];
      if (view && !view.webContents.isDestroyed()) {
        if (bounds) view.setBounds(bounds);
        view.setVisible(!suppressed && visible && !!bounds && bounds.width > 0 && bounds.height > 0);
      }
    }
  }

  function changed() {
    if (disposed) return;
    setBounds(boundsBySlot, suppressed);
    onChange();
  }

  function isActive(panel, owner = panel.owner) {
    return !disposed && !suppressed && !!owner && panel.owner === owner && panel.visible;
  }

  function notifyContext() {
    for (const panel of panels.values()) {
      if (panel.status === 'ready' && isActive(panel) && panel.manifest.permissions.includes('notes.readActive')) {
        panel.view.webContents.send(contextChannel);
      }
    }
  }

  function closePage(panel) {
    if (panel.owner) editor.invalidate(panel.owner);
    panel.owner = null;
    panel.busy = null;
    panel.entry = null;
    const view = panel.view;
    panel.view = null;
    if (!view) return;
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  function serviceStopped(panel, service) {
    void rm(service.scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    if (panel.service !== service || disposed) return;
    panel.service = null;
    if (panel.status !== 'ready') return;
    fail(panel, new Error(`${panel.manifest.name}服务已退出。请重新加载插件。`));
  }

  async function serviceURL(panel, owner) {
    if (panel.service?.origin && !panel.service.closed) return panel.service.origin;
    const dataDir = path.join(profile, 'PluginData', panel.id);
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const scratch = await mkdtemp(path.join(tmpdir(), 'mdai-notes-plugin-'));
    if (panel.owner !== owner || disposed) {
      await rm(scratch, { recursive: true, force: true });
      throw new Error('插件页面已经关闭。');
    }
    const readyFile = path.join(scratch, 'ready.json');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', PMASTER_PLUGIN_DATA_DIR: dataDir, PMASTER_PLUGIN_READY_FILE: readyFile };
    delete env.NODE_OPTIONS;
    let child;
    try {
      child = spawn(process.execPath, [panel.serviceEntry], { cwd: panel.directory, env, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (error) {
      await rm(scratch, { recursive: true, force: true });
      throw error;
    }
    const service = { child, scratch, stderr: '', closed: false };
    panel.service = service;
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => { service.stderr = (service.stderr + text).slice(-2048); });
    child.on('error', error => { service.stderr = error.message; });
    service.exited = new Promise(resolve => child.once('close', () => {
      service.closed = true;
      resolve();
      serviceStopped(panel, service);
    }));
    const deadline = Date.now() + 15_000;
    try {
      while (!service.closed && panel.owner === owner && !disposed && Date.now() < deadline) {
        const ready = await readFile(readyFile, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (ready) {
          service.origin = checkedWorkspaceURL(JSON.parse(ready).url);
          return service.origin;
        }
        await delay(65);
      }
      const details = service.stderr.trim();
      throw new Error(`${panel.manifest.name}服务${service.closed ? '启动失败' : '未在规定时间内就绪'}。${details ? `\n${details}` : ''}`);
    } catch (error) {
      if (panel.service === service) panel.service = null;
      await stopService(service);
      throw error;
    }
  }

  function fail(panel, error) {
    closePage(panel);
    panel.error = error.message;
    panel.status = 'error';
    changed();
  }

  function installSession(panel, session) {
    if (panel.session) return;
    panel.session = session;
    session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    session.setPermissionCheckHandler(() => false);
    panel.download = (event, item, contents) => {
      try {
        if (contents !== panel.view?.webContents || !isActive(panel) || !isLocalDownload(panel, item.getURL())) {
          event.preventDefault();
          return;
        }
        const name = path.basename(item.getFilename().replaceAll('\\', '/')).replace(/[<>:"|?*\u0000-\u001f]/gu, '_');
        item.setSaveDialogOptions({ title: '保存插件文件', defaultPath: name && name !== '.' && name !== '..' ? name : '笔记.md' });
      } catch {
        event.preventDefault();
      }
    };
    session.on('will-download', panel.download);
  }

  async function load(panel) {
    closePage(panel);
    panel.error = undefined;
    panel.status = 'loading';
    const owner = randomUUID();
    panel.owner = owner;
    changed();
    try {
      const origin = panel.serviceEntry ? await serviceURL(panel, owner) : null;
      if (disposed || panel.owner !== owner) return;
      const entry = origin ? new URL(panel.manifest.entry, origin) : pathToFileURL(panel.localEntry);
      if (origin && (entry.origin !== origin.origin || entry.username || entry.password)) throw new Error('插件服务返回的页面地址无效。');
      const view = new WebContentsView({ webPreferences: {
        contextIsolation: true, sandbox: true, nodeIntegration: false, partition: panel.partition,
        preload: path.join(__dirname, 'plugin-preload.cjs'),
      } });
      panel.entry = entry;
      panel.view = view;
      view.setVisible(false);
      window.contentView.addChildView(view);
      const contents = view.webContents;
      installSession(panel, contents.session);
      const guard = event => { if (!event.isMainFrame || !matchesEntry(entry, event.url)) event.preventDefault(); };
      contents.on('will-frame-navigate', guard);
      contents.on('will-redirect', guard);
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('render-process-gone', () => {
        if (panel.owner === owner && !disposed) fail(panel, new Error('插件页面已退出。请重新加载插件。'));
      });
      await contents.loadURL(entry.href);
      if (panel.owner !== owner || disposed) return;
      panel.status = 'ready';
      changed();
      notifyContext();
    } catch (error) {
      if (panel.owner === owner && !disposed) fail(panel, error);
    }
  }

  async function toggle(id) {
    const panel = requirePanel(id);
    if (panel.visible) return hide(id);
    panel.visible = true;
    if (panel.status === 'closed' || panel.status === 'error') await load(panel);
    else {
      changed();
      notifyContext();
    }
  }

  function hide(id) {
    const panel = requirePanel(id);
    panel.visible = false;
    if (panel.owner) editor.invalidate(panel.owner);
    changed();
  }

  async function reload(id) {
    const panel = requirePanel(id);
    if (!panel.busy) await load(panel);
  }

  async function close(id) {
    const panel = requirePanel(id);
    panel.visible = false;
    panel.status = 'closed';
    panel.error = undefined;
    closePage(panel);
    if (panel.session) panel.session.removeListener('will-download', panel.download);
    panel.session = undefined;
    panel.partition = `mdai-plugin-${randomUUID()}`;
    const service = panel.service;
    panel.service = null;
    changed();
    await stopService(service);
  }

  function settingsFile(panel) {
    return path.join(profile, 'PluginData', panel.id, 'host-settings.json');
  }

  async function getSettings(panel) {
    if (getWorkspace()) return { directory: getWorkspace() };
    try {
      const { directory } = JSON.parse(await readFile(settingsFile(panel), 'utf8'));
      return { directory: typeof directory === 'string' && path.isAbsolute(directory) ? directory : null };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { directory: null };
    }
  }

  async function chooseDirectory(panel) {
    if (getWorkspace()) return getSettings(panel);
    const current = await getSettings(panel);
    const choice = await dialog.showOpenDialog(window, {
      title: '选择笔记工作目录', buttonLabel: '选择', defaultPath: current.directory ?? undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return current;
    const directory = await realpath(choice.filePaths[0]);
    const file = settingsFile(panel);
    const pending = `${file}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      await writeFile(pending, JSON.stringify({ directory }), { flag: 'wx', mode: 0o600 });
      await rename(pending, file);
    } finally {
      await rm(pending, { force: true });
    }
    return { directory };
  }

  async function createNote(panel, params) {
    const name = noteTitle(params.title);
    if (params.markdown != null && typeof params.markdown !== 'string') throw new Error('笔记正文必须是 Markdown 文本。');
    const { directory } = await getSettings(panel);
    if (!directory) throw new Error('请先选择笔记工作目录。');
    const folder = await realpath(directory);
    if (!(await stat(folder)).isDirectory()) throw new Error('选定的笔记工作目录已不可用。');
    const filename = `${name}.md`;
    const file = path.join(folder, filename);
    try {
      await writeFile(file, params.markdown ?? `# ${name}\n\n`, { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(`工作目录中已有「${filename}」，请换个标题。`);
      throw error;
    }
    try {
      return { name: filename, ...await registerNote(file) };
    } catch (error) {
      return { name: filename, warning: `文件已创建于 ${file}。登记或打开笔记时遇到问题：${error.message}` };
    }
  }

  const handlers = {
    getSettings: panel => getSettings(panel),
    chooseDirectory: panel => chooseDirectory(panel),
    createNote: (panel, _owner, params) => createNote(panel, params),
    getActiveDocument: () => editor.getActiveDocument(),
    getSelection: (_panel, owner, params) => editor.getSelection(owner, params),
    replaceSelection: (_panel, owner, params) => editor.replaceSelection(owner, params),
  };
  const queuedMethods = new Set(['createNote', 'getActiveDocument', 'getSelection', 'replaceSelection']);

  ipcMain.handle(invokeChannel, async (event, message) => {
    const panel = [...panels.values()].find(item => event.sender === item.view?.webContents);
    const frame = event.senderFrame;
    if (!panel || frame?.parent !== null || !matchesEntry(panel.entry, frame.url) || !isActive(panel)) {
      return { error: '插件页面已关闭或已重载。' };
    }
    try {
      const { method, params = {} } = message ?? {};
      if (!requestPermissions.has(method) || !params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error('插件请求格式无效或宿主不支持此操作。');
      }
      const permission = requestPermissions.get(method);
      const { id, manifest, owner } = panel;
      if (!permission) return { value: { id, name: manifest.name, apiVersion: manifest.apiVersion, permissions: [...manifest.permissions].sort() } };
      if (!manifest.permissions.includes(permission)) throw new Error(`插件未声明接口权限 ${permission}。`);
      if (panel.busy) throw new Error('请等上一个插件操作完成。');
      const request = Symbol();
      panel.busy = request;
      try {
        const perform = async () => {
          if (!isActive(panel, owner)) throw new Error('请先打开插件侧栏。');
          const value = await handlers[method](panel, owner, params);
          if (!isActive(panel, owner)) {
            editor.invalidate(owner);
            throw new Error('插件侧栏已关闭。');
          }
          return { value };
        };
        return queuedMethods.has(method) ? await serialize(perform) : await perform();
      } finally {
        if (panel.busy === request) panel.busy = null;
      }
    } catch (error) {
      return { error: error.message };
    }
  });

  return {
    snapshot, setBounds, toggle, hide, reload, close, notifyContext,
    reveal(id) { shell.showItemInFolder(requirePanel(id).directory); },
    async dispose() {
      if (disposed) return;
      disposed = true;
      try { await Promise.all([...panels.keys()].map(close)); }
      finally { ipcMain.removeHandler(invokeChannel); }
    },
  };
}

module.exports = { createPluginHost };
