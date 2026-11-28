const { app, BrowserWindow, dialog, ipcMain, Menu, shell, WebContentsView } = require('electron');
const { mkdirSync } = require('node:fs');
const { stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const { markdownExtensions, openLibrary, scanNotes } = require('./library.cjs');

const sidebarWidth = 252;
const toolbarHeight = 92;
const shellPage = path.join(__dirname, 'renderer', 'index.html');
const shellURL = pathToFileURL(shellPage).href;
const formats = [{ name: 'Markdown', extensions: markdownExtensions.map(ext => ext.slice(1)) }];

app.setName('MdAI');
const profileOverride = app.commandLine.getSwitchValue('user-data-dir');
if (profileOverride) {
  mkdirSync(profileOverride, { recursive: true });
  app.setPath('userData', profileOverride);
}
const profile = app.getPath('userData');
const notesData = path.join(profile, 'NotesWindow');
process.argv.push(`--data-dir=${notesData}`);

let library;
let window;
let editor;
let editorReady;
let origin;
let stopService;
let activeId = null;
let activeMode = 'source';
let markdown = true;
let tabs = [];
let queue = Promise.resolve();
let closing = false;
let allowClose = false;

function serialize(action) {
  const result = queue.then(action);
  queue = result.catch(() => {});
  return result;
}

async function startService() {
  const notes = require('../server/index.js');
  const { registerAction } = require('../action.js');
  const { getProxyDispatcher, newProxyDispatcher } = require('../proxy-dispatcher.js');
  const config = require('../config.js').default;
  require('../proxy.js');
  require('../i18n.js');
  registerAction('get-proxy-dispatcher', getProxyDispatcher);
  registerAction('new-proxy-dispatcher', newProxyDispatcher);
  registerAction('show-open-dialog', options => dialog.showOpenDialog(window, options));
  registerAction('get-main-widow', () => undefined);
  for (const name of ['refresh-menus', 'shortcuts.reload', 'updater.change-source', 'show-main-window', 'hide-main-window']) {
    registerAction(name, () => {});
  }
  require('../startup.js').default();
  config.set('editor.external-file-readonly', false);
  config.set('extension.auto-upgrade', false);
  const { server } = notes.default(0, { embedded: true });
  await once(server, 'listening');
  stopService = () => {
    server.close();
    return notes.killPtyProcesses();
  };
  origin = `http://127.0.0.1:${server.address().port}`;
}

function snapshot(message = '') {
  return { ...library.snapshot(), tabs, activeId, activeMode, markdown, message };
}

function publish(message) {
  if (window && !window.isDestroyed()) window.webContents.send('workspace:changed', snapshot(message));
}

function editorCommand(code, ...args) {
  const content = editor.webContents;
  if (new URL(content.getURL()).origin !== origin) throw new Error('无法连接笔记编辑器。');
  const values = JSON.stringify(args).replace(/</g, '\\u003c');
  return content.executeJavaScript(`(${code})(...${values})`);
}

async function setMode(mode) {
  if (!activeId) return;
  if (!['source', 'preview', 'split'].includes(mode)) throw new Error('未知的编辑模式。');
  const nextMode = markdown ? mode : 'source';
  await editorCommand(mode => {
    const ctx = window.ctx;
    const state = ctx.store.state;
    state.showSide = false;
    state.showEditor = mode !== 'preview';
    state.showView = mode !== 'source';
    ctx.layout.emitResize();
    if (mode !== 'source') ctx.lib.vue.nextTick(() => ctx.view.render());
  }, nextMode);
  activeMode = nextMode;
  tabs = tabs.map(tab => tab.id === activeId ? { ...tab, mode: nextMode } : tab);
}

async function openNote(id) {
  const note = library.note(id);
  const info = await stat(note.path);
  if (!info.isFile()) throw new Error('文件已移动或被删除。');
  await editorReady;
  editor.setVisible(true);
  try {
    const result = await editorCommand(async (filePath, isWindows) => {
      const ctx = window.ctx;
      const normalize = value => {
        const slash = String(value ?? '').replaceAll('\\', '/');
        return isWindows ? slash.toLowerCase() : slash;
      };
      await ctx.doc.switchDocByPath(filePath);
      const file = ctx.store.state.currentFile;
      if (normalize(file?.absolutePath) !== normalize(filePath) || file?.status !== 'loaded') {
        throw new Error('无法打开文件。');
      }
      return ctx.doc.isMarkdownFile(file);
    }, note.path, process.platform === 'win32');
    markdown = result;
    activeId = id;
    const existing = tabs.find(tab => tab.id === id);
    if (!existing) tabs = [...tabs, { ...note, mode: 'source' }];
    await setMode(existing?.mode ?? 'source');
  } catch (error) {
    editor.setVisible(Boolean(activeId));
    throw error;
  }
}

async function saveNote() {
  if (activeId) await editorCommand(() => window.ctx.doc.ensureCurrentFileSaved());
}

async function closeTab(id) {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return;
  if (id === activeId) {
    const next = tabs[index + 1] ?? tabs[index - 1];
    await editorCommand(() => window.ctx.doc.switchDoc(null));
    activeId = null;
    editor.setVisible(false);
    tabs = tabs.filter(tab => tab.id !== id);
    if (next) await openNote(next.id);
    return;
  }
  tabs = tabs.filter(tab => tab.id !== id);
}

async function importNotes(paths, categoryId, openFirst = false) {
  const { files, skipped } = await scanNotes(paths);
  if (!files.length) return '没有找到可导入的 Markdown 文件。';
  const { ids, added } = library.addNotes(files, categoryId);
  if (openFirst) await openNote(ids[0]);
  return `已添加 ${added} 个文件${skipped.length ? `，跳过 ${skipped.length} 项` : ''}。`;
}

function installCommands() {
  const commands = {
    'snapshot': () => undefined,
    'import-files': async categoryId => {
      const selection = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], filters: formats });
      if (!selection.canceled) return importNotes(selection.filePaths, categoryId, selection.filePaths.length === 1);
    },
    'import-folder': async categoryId => {
      const selection = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      if (!selection.canceled) return importNotes(selection.filePaths, categoryId);
    },
    'drop-files': (paths, categoryId) => importNotes(paths.filter(file => typeof file === 'string' && path.isAbsolute(file)), categoryId),
    'new-note': async categoryId => {
      const selection = await dialog.showSaveDialog(window, { defaultPath: '未命名.md', filters: formats });
      if (selection.canceled || !selection.filePath) return;
      const file = markdownExtensions.includes(path.extname(selection.filePath).toLowerCase())
        ? selection.filePath : `${selection.filePath}.md`;
      await writeFile(file, '', { flag: 'wx' });
      return importNotes([file], categoryId, true);
    },
    'open-note': openNote,
    'close-tab': closeTab,
    'save-note': async () => { await saveNote(); return '已检查保存状态。'; },
    'set-overlay': visible => editor.setVisible(!visible && Boolean(activeId)),
    'set-mode': setMode,
    'save-category': data => library.saveCategory(data),
    'remove-category': id => library.removeCategory(id),
    'move-note': (id, categoryId) => library.moveNote(id, categoryId),
    'remove-note': async id => { await closeTab(id); library.removeNote(id); },
    'reveal-note': id => shell.showItemInFolder(library.note(id).path),
  };
  ipcMain.handle('workspace:command', (event, command, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== shellURL || !Object.hasOwn(commands, command)) {
      throw new Error('无法执行此操作。');
    }
    return serialize(async () => {
      try {
        return snapshot(await commands[command](...args));
      } catch (error) {
        publish();
        throw error;
      }
    });
  });
}

function safeEditorNavigation(content) {
  const guard = event => {
    if (event.isMainFrame && new URL(event.url).origin !== origin) event.preventDefault();
  };
  content.on('will-frame-navigate', guard);
  content.on('will-redirect', guard);
  content.setWindowOpenHandler(({ url }) => {
    if (['https:', 'http:', 'mailto:'].includes(new URL(url).protocol) && new URL(url).origin !== origin) {
      void shell.openExternal(url).catch(console.error);
    }
    return { action: 'deny' };
  });
  content.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  content.session.setPermissionCheckHandler(() => false);
}

function createWindow() {
  window = new BrowserWindow({
    title: 'MdAI', width: 1240, height: 780, minWidth: 740, minHeight: 480,
    backgroundColor: '#f5f4f0',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true },
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.setVisualZoomLevelLimits(1, 1);
  editor = new WebContentsView({ webPreferences: { sandbox: true, partition: 'mdai-editor' } });
  window.contentView.addChildView(editor);
  editor.setVisible(false);
  safeEditorNavigation(editor.webContents);
  const layout = () => {
    const [width, height] = window.getContentSize();
    editor.setBounds({ x: sidebarWidth, y: toolbarHeight, width: width - sidebarWidth, height: height - toolbarHeight });
  };
  layout();
  window.on('resize', layout);
  window.on('close', event => {
    if (allowClose) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void serialize(saveNote).then(() => {
      allowClose = true;
      window.close();
    }).catch(error => publish(error.message)).finally(() => { closing = false; });
  });
  window.on('closed', () => {
    editor.webContents.close();
    window = null;
  });
  const editorURL = `${origin}/?pmaster=1`;
  editorReady = editor.webContents.loadURL(editorURL).then(async () => {
    await editor.webContents.insertCSS('.layout > .header, .layout > .footer, .layout > .main > .left, .layout .right-before, .layout .terminal {display:none!important}');
    await editorCommand(() => new Promise((resolve, reject) => {
      const deadline = Date.now() + 30000;
      function check() {
        if (window.__pmasterReady) resolve();
        else if (Date.now() >= deadline) reject(new Error('笔记编辑器启动超时。'));
        else setTimeout(check, 60);
      }
      check();
    }));
  });
  void editorReady.catch(error => publish(error.message));
  return window.loadFile(shellPage);
}

async function start() {
  mkdirSync(profile, { recursive: true });
  library = openLibrary(path.join(profile, 'library.sqlite'));
  await startService();
  installCommands();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => void serialize(saveNote).catch(error => publish(error.message)) },
      { label: '关闭标签', accelerator: 'CmdOrCtrl+W', click: () => {
        if (activeId) void serialize(() => closeTab(activeId)).then(() => publish()).catch(error => publish(error.message));
      } },
      { type: 'separator' }, { label: '退出', role: 'quit' },
    ] },
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ]));
  await createWindow();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    library?.close();
    void stopService?.().catch(console.error);
  });
  void app.whenReady().then(start).catch(error => {
    console.error(error);
    dialog.showErrorBox('MdAI', error.message);
    app.exit(1);
  });
}
