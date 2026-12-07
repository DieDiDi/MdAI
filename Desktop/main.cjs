const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, WebContentsView } = require('electron');
const { constants, mkdirSync, readFileSync, writeFileSync, renameSync } = require('node:fs');
const { stat, writeFile, realpath, link, unlink, copyFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const { markdownExtensions, openLibrary, scanNotes } = require('./library.cjs');
const { openWorkspace, validName } = require('./workspace-library.cjs');
const { createPluginEditor } = require('./plugin-editor.cjs');
const { createPluginHost } = require('./plugin-host.cjs');

const compactTitlebar = process.platform === 'win32';
const sidebarWidth = compactTitlebar ? 224 : 252;
const railWidth = 36;
const titlebarHeight = 44;
const workspaceTop = compactTitlebar ? titlebarHeight : 92;
const pluginHeaderHeight = 36;
const minimumPanelWidth = 195;
const minimumEditorWidth = 340;
const shellPage = path.join(__dirname, 'renderer', 'index.html');
const shellURL = pathToFileURL(shellPage).href + (compactTitlebar ? '?titlebar=compact' : '');
const formats = [{ name: 'Markdown', extensions: markdownExtensions.map(ext => ext.slice(1)) }];
const defaultNoteMode = 'preview';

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
let legacyLibrary;
const workspacePreference = path.join(profile, 'workspace.json');
const categorySortPreference = path.join(profile, 'category-sort.json');
let categorySameLevelOnly = true;
let window;
let editor;
let editorReady;
let pluginEditor;
let pluginHost;
let origin;
let stopService;
let panelWidths = { left: 0, right: 0 };
let overlayVisible = false;
let settingsVisible = false;
let activeId = null;
let activeMode = defaultNoteMode;
let editMode = false;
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
  const { initEnvs } = require('../envs.js');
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
  initEnvs();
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
  return { ...library.snapshot(), workspace: library.root ?? null, categorySameLevelOnly, tabs, activeId, activeMode, editMode, markdown,
    plugins: pluginHost?.snapshot() ?? [], panelWidths, message };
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

function layoutWorkspace() {
  if (!window || window.isDestroyed()) return;
  const [width, height] = window.getContentSize();
  const x = sidebarWidth + railWidth;
  const visible = pluginHost?.snapshot().filter(item => item.visible) ?? [];
  const left = visible.find(item => item.slot === 'left')?.preferredWidth ?? 0;
  const rightPlugin = visible.find(item => item.slot === 'right');
  const right = compactTitlebar && rightPlugin?.id === 'notes-scripts' ? 236 : rightPlugin?.preferredWidth ?? 0;
  const minimum = visible.length * minimumPanelWidth;
  const extra = Math.max(0, width - x - minimumEditorWidth - minimum);
  const desiredExtra = Math.max(0, left + right - minimum);
  const scale = desiredExtra ? Math.min(1, extra / desiredExtra) : 1;
  const panelWidth = preferred => preferred ? minimumPanelWidth + Math.floor((preferred - minimumPanelWidth) * scale) : 0;
  panelWidths = { left: panelWidth(left), right: panelWidth(right) };
  const center = Math.max(1, width - x - panelWidths.left - panelWidths.right);
  const settingsTop = compactTitlebar ? titlebarHeight : 0;
  editor.setBounds(settingsVisible
    ? { x: 0, y: settingsTop, width, height: Math.max(1, height - settingsTop) }
    : { x: x + panelWidths.left, y: workspaceTop, width: center, height: Math.max(1, height - workspaceTop) });
  editor.setVisible(!overlayVisible && (settingsVisible || Boolean(activeId)));
  const y = workspaceTop + pluginHeaderHeight;
  pluginHost?.setBounds({
    left: { x, y, width: panelWidths.left, height: Math.max(1, height - y) },
    right: { x: x + panelWidths.left + center, y, width: panelWidths.right, height: Math.max(1, height - y) },
  }, overlayVisible || settingsVisible);
}

async function openEditorSettings() {
  await editorReady;
  if (settingsVisible) {
    editor.webContents.focus();
    return;
  }
  settingsVisible = true;
  try {
    layoutWorkspace();
    editor.webContents.focus();
    await editorCommand(async () => {
      const { setting, store } = window.ctx;
      await setting.showSettingPanel('view.default-previewer-fit-width');
      await new Promise(resolve => {
        const check = () => {
          // Settings can open another Yank Note dialog, such as the shortcut manager.
          if (store.state.showSetting || document.body.querySelector(':scope > .mask-wrapper')) return;
          observer.disconnect();
          resolve();
        };
        const observer = new MutationObserver(check);
        observer.observe(document.body, { childList: true });
        check();
      });
    });
  } finally {
    settingsVisible = false;
    layoutWorkspace();
  }
}

function refreshPluginLayout() {
  if (!window || window.isDestroyed()) return;
  const count = pluginHost?.snapshot().filter(item => item.visible).length ?? 0;
  const [width, height] = window.getSize();
  const [contentWidth] = window.getContentSize();
  const minimum = Math.max(740, sidebarWidth + railWidth + count * minimumPanelWidth + minimumEditorWidth + width - contentWidth);
  window.setMinimumSize(minimum, 480);
  if (width < minimum) window.setSize(minimum, height);
  layoutWorkspace();
  publish();
}

async function applyEditorLayout(note, mode, editing) {
  await editorCommand(async (mode, editing, file) => {
    const ctx = window.ctx;
    const setEditMode = window.__newApp3SetEditMode;
    if (editing) {
      if (!setEditMode?.(true, [file], file.path)) throw new Error('无法进入编辑模式。');
    } else {
      setEditMode?.(false, [], null);
    }
    const state = ctx.store.state;
    state.showSide = false;
    state.showEditor = editing || mode !== 'preview';
    state.showView = editing || mode !== 'source';
    ctx.layout.emitResize();
    await ctx.lib.vue.nextTick();
    if (editing) ctx.editor.getEditor()?.focus();
    if (state.showView) ctx.view.render();
  }, mode, editing, { path: note.path, title: note.name });
}

async function setMode(mode) {
  if (!activeId || editMode) return;
  if (mode !== 'source' && mode !== 'preview' && (compactTitlebar || mode !== 'split')) {
    throw new Error('未知的显示方式。');
  }
  const nextMode = markdown ? mode : 'source';
  await applyEditorLayout(library.note(activeId), nextMode, false);
  activeMode = nextMode;
  tabs = tabs.map(tab => tab.id === activeId ? { ...tab, mode: nextMode } : tab);
}

async function toggleEditMode() {
  if (!activeId || !markdown) return;
  const editing = !editMode;
  await applyEditorLayout(library.note(activeId), activeMode, editing);
  editMode = editing;
}

async function openNote(id) {
  const note = library.note(id);
  const info = await stat(note.path);
  if (!info.isFile()) throw new Error('文件已移动或被删除。');
  await editorReady;
  if (activeId !== id) pluginEditor.invalidate();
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
    const existing = tabs.find(tab => tab.id === id);
    const nextMode = result ? (existing?.mode ?? defaultNoteMode) : 'source';
    const editing = result && editMode;
    await applyEditorLayout(note, nextMode, editing);
    markdown = result;
    activeId = id;
    activeMode = nextMode;
    editMode = editing;
    if (!existing) tabs = [...tabs, { ...note, mode: nextMode }];
    layoutWorkspace();
    pluginHost.notifyContext();
  } catch (error) {
    layoutWorkspace();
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
    pluginEditor.invalidate();
    await editorCommand(() => window.ctx.doc.switchDoc(null));
    activeId = null;
    layoutWorkspace();
    tabs = tabs.filter(tab => tab.id !== id);
    try {
      if (next) await openNote(next.id);
    } finally {
      if (!activeId && editMode) {
        editMode = false;
        await editorCommand(() => { window.__newApp3SetEditMode?.(false, [], null); });
      }
      pluginHost.notifyContext();
    }
    return;
  }
  tabs = tabs.filter(tab => tab.id !== id);
}

async function importNotes(paths, categoryId, openFirst = false) {
  const { files, skipped } = await scanNotes(paths);
  if (!files.length) return '没有找到可导入的 Markdown 文件。';
  const isWorkspace = Boolean(library.root);
  const folders = isWorkspace ? await Promise.all(paths.map(async source => {
    try {
      const file = await realpath(source);
      return (await stat(file)).isDirectory() ? file : null;
    } catch { return null; }
  })) : [];
  const { ids, added } = isWorkspace ? library.importNotes(files, categoryId, folders.filter(Boolean)) : library.addNotes(files, categoryId);
  if (openFirst || (isWorkspace && files.length === 1 && added === 0)) await openNote(ids[0]);
  return `已添加 ${added} 个文件${skipped.length ? `，跳过 ${skipped.length} 项` : ''}。`;
}

async function registerPluginNote(file) {
  const { files } = await scanNotes([file]);
  if (!files.length) throw new Error('笔记已创建，但无法登记到笔记库。');
  const { ids } = library.root ? library.importNotes(files, null) : library.addNotes(files, null);
  try {
    await openNote(ids[0]);
    return {};
  } catch (error) {
    return { warning: `笔记已加入笔记库。${error.message}` };
  } finally {
    publish();
  }
}

function pluginMenuItems(plugin) {
  const run = method => () => void serialize(() => pluginHost[method](plugin.id)).catch(error => publish(error.message));
  return [
    { label: plugin.visible ? '收起插件' : '打开插件', click: run('toggle') },
    { label: '重新载入', enabled: plugin.status !== 'closed', click: run('reload') },
    { label: '退出插件', enabled: plugin.status !== 'closed', click: run('close') },
    { type: 'separator' },
    { label: '打开插件目录', click: run('reveal') },
  ];
}

function showPluginMenu(id) {
  const plugin = pluginHost.snapshot().find(item => item.id === id);
  if (!plugin) throw new Error('插件不存在。');
  Menu.buildFromTemplate(pluginMenuItems(plugin)).popup({ window });
}

function popupPosition(x, y) {
  const [width, height] = window.getContentSize();
  if (!compactTitlebar || !Number.isInteger(x) || !Number.isInteger(y) ||
      x < 0 || x >= width || y < 0 || y >= height) return null;
  return { window, x, y };
}

function isEditorMainFrame(event) {
  const frame = event.senderFrame;
  if (event.sender !== editor?.webContents || frame?.parent !== null) return false;
  const url = URL.parse(frame.url);
  return url?.origin === origin && url.pathname === '/' && url.searchParams.get('pmaster') === '1';
}

async function closeWorkspaceTabs() {
  await saveNote();
  for (const tab of tabs.filter(tab => tab.id !== activeId)) await closeTab(tab.id);
  if (activeId) await closeTab(activeId);
}

function writePreference(file, value) {
  const pending = file + '.tmp';
  writeFileSync(pending, JSON.stringify(value));
  renameSync(pending, file);
}

async function selectWorkspace(migrate) {
  const selection = await dialog.showOpenDialog(window, {
    title: migrate ? '复制旧库到工作目录' : '创建或打开工作目录',
    defaultPath: library.root, properties: ['openDirectory', 'createDirectory'],
  });
  if (selection.canceled || !selection.filePaths[0]) return;
  await closeWorkspaceTabs();
  const next = openWorkspace(selection.filePaths[0]);
  try {
    const failures = migrate ? next.migrate(legacyLibrary.snapshot()) : [];
    writePreference(workspacePreference, next.root);
    if (library !== legacyLibrary) library.close();
    library = next;
    if (failures.length) return '部分笔记未迁入：' + failures.join('、');
  } catch (error) {
    next.close();
    throw error;
  }
}

async function renameWorkspaceNote(id, name) {
  if (!library.root) throw new Error('请先打开工作目录。');
  const original = library.note(id).path;
  const target = path.join(path.dirname(original), validName(name, path.extname(original)));
  if (original === target) return;
  const tab = tabs.find(item => item.id === id);
  if (activeId === id) await saveNote();
  if (tab) await closeTab(id);
  try {
    try {
      await link(original, target);
    } catch (error) {
      if (!['ENOTSUP', 'ENOSYS', 'EXDEV', 'EPERM'].includes(error.code)) throw error;
      await copyFile(original, target, constants.COPYFILE_EXCL);
    }
    try {
      library.relocate(id, target);
      try { await unlink(original); }
      catch (error) {
        library.relocate(id, original);
        throw error;
      }
    } catch (error) {
      await unlink(target);
      throw error;
    }
  } finally {
    if (tab) {
      await openNote(id);
      await setMode(tab.mode);
    }
  }
}

function installCommands() {
  ipcMain.on('workspace:plugin-context', event => {
    if (isEditorMainFrame(event)) pluginHost?.notifyContext();
  });
  const commands = {
    'snapshot': () => undefined,
    'open-workspace': () => selectWorkspace(false),
    'migrate-workspace': () => selectWorkspace(true),
    'legacy-workspace': async () => {
      if (!library.root) return;
      await closeWorkspaceTabs();
      writePreference(workspacePreference, null);
      library.close();
      library = legacyLibrary;
    },
    'refresh-workspace': async () => {
      if (!library.root) return;
      await closeWorkspaceTabs();
      library.refresh();
    },
    'reveal-workspace': () => { if (library.root) return shell.openPath(library.root); },
    'rename-note': renameWorkspaceNote,
    'delete-note': async id => {
      if (!library.root) throw new Error('请先打开工作目录。');
      const note = library.note(id);
      if (activeId === id) await saveNote();
      await closeTab(id);
      await shell.trashItem(note.path);
      library.forget(id);
    },
    'open-settings': () => { void openEditorSettings().catch(error => publish(error.message)); },
    'application-menu': (x, y) => {
      const position = popupPosition(x, y);
      if (position) Menu.getApplicationMenu()?.popup(position);
    },
    'plugins-menu': (x, y) => {
      const position = popupPosition(x, y);
      if (!position) return;
      const items = pluginHost.snapshot().map(plugin => ({ label: plugin.name, submenu: pluginMenuItems(plugin) }));
      if (items.length) Menu.buildFromTemplate(items).popup(position);
    },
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
      if (library.root) throw new Error('请先输入文件名。');
      const selection = await dialog.showSaveDialog(window, { defaultPath: '未命名.md', filters: formats });
      if (selection.canceled || !selection.filePath) return;
      const file = markdownExtensions.includes(path.extname(selection.filePath).toLowerCase())
        ? selection.filePath : `${selection.filePath}.md`;
      await writeFile(file, '', { flag: 'wx' });
      return importNotes([file], categoryId, true);
    },
    'create-workspace-note': async (name, categoryId) => {
      if (!library.root) throw new Error('请先打开工作目录。');
      const file = path.join(library.root, validName(name));
      await writeFile(file, '', { flag: 'wx' });
      let result;
      try { result = library.addNotes([file], categoryId); }
      catch (error) { await unlink(file); throw error; }
      await openNote(result.ids[0]);
    },
    'open-note': openNote,
    'close-tab': closeTab,
    'save-note': async () => { await saveNote(); return '已检查保存状态。'; },
    'set-overlay': visible => {
      overlayVisible = Boolean(visible);
      layoutWorkspace();
    },
    'toggle-plugin': id => pluginHost.toggle(id),
    'reload-plugin': id => pluginHost.reload(id),
    'reveal-plugin': id => pluginHost.reveal(id),
    'plugin-menu': showPluginMenu,
    'set-mode': setMode,
    'toggle-edit-mode': toggleEditMode,
    'save-category': data => library.saveCategory(data),
    'category-sort-mode': sameLevelOnly => {
      if (!compactTitlebar || typeof sameLevelOnly !== 'boolean' || sameLevelOnly === categorySameLevelOnly) return;
      writePreference(categorySortPreference, sameLevelOnly);
      categorySameLevelOnly = sameLevelOnly;
    },
    'reorder-category': (id, anchorId, after) => library.reorderCategory(id, anchorId, after),
    'move-category': (id, parentId) => {
      if (compactTitlebar && !categorySameLevelOnly) library.moveCategory(id, parentId);
    },
    'remove-category': id => library.removeCategory(id),
    'move-note': (id, categoryId) => library.moveNote(id, categoryId),
    'remove-note': async id => {
      if (!library.root) await closeTab(id);
      library.removeNote(id);
    },
    'reveal-note': id => shell.showItemInFolder(library.note(id).path),
  };
  const isWorkspaceFrame = event => event.sender === window?.webContents && event.senderFrame?.url === shellURL;
  ipcMain.handle('workspace:command', (event, command, ...args) => {
    if (!isWorkspaceFrame(event) || !Object.hasOwn(commands, command)) {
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
  ipcMain.handle('workspace:note-menu', (event, items, x, y) => {
    if (!isWorkspaceFrame(event)) throw new Error('无法打开文件菜单。');
    const position = popupPosition(x, y);
    if (!position || !activeId || !Array.isArray(items) || !items.length || items.length > 5 ||
        !items.every(item => item && typeof item.id === 'string' && typeof item.label === 'string')) return null;
    return new Promise(resolve => {
      const menu = Menu.buildFromTemplate(items.map(({ id, label }) => ({
        label, click: () => resolve(id),
      })));
      menu.popup({ ...position, callback: () => resolve(null) });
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

function titlebarOverlay() {
  const dark = nativeTheme.shouldUseDarkColors;
  return { height: titlebarHeight, color: dark ? '#222326' : '#f4f5f6', symbolColor: dark ? '#e9e9eb' : '#242629' };
}

function createWindow() {
  const overlay = compactTitlebar ? titlebarOverlay() : null;
  window = new BrowserWindow({
    title: 'MdAI', width: 1240, height: 780, minWidth: 740, minHeight: 480,
    backgroundColor: overlay?.color ?? '#f5f4f0',
    ...(overlay && { titleBarStyle: 'hidden', titleBarOverlay: overlay }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true },
  });
  const syncTitlebar = () => window?.setTitleBarOverlay(titlebarOverlay());
  if (compactTitlebar) {
    window.setMenuBarVisibility(false);
    nativeTheme.on('updated', syncTitlebar);
  }
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.setVisualZoomLevelLimits(1, 1);
  editor = new WebContentsView({
    webPreferences: { sandbox: true, partition: 'mdai-editor', preload: path.join(__dirname, 'editor-preload.cjs') },
  });
  window.contentView.addChildView(editor);
  editor.setVisible(false);
  safeEditorNavigation(editor.webContents);
  pluginEditor = createPluginEditor({ editorCommand, getActiveNote: () => activeId ? library.note(activeId) : null,
    focusEditor: () => editor.webContents.focus() });
  pluginHost = createPluginHost({ window, profile, editor: pluginEditor, registerNote: registerPluginNote, getWorkspace: () => library.root, serialize,
    onChange: refreshPluginLayout });
  layoutWorkspace();
  window.on('resize', () => { layoutWorkspace(); publish(); });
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
    if (compactTitlebar) nativeTheme.off('updated', syncTitlebar);
    editor.webContents.close();
    window = null;
  });
  const editorURL = `${origin}/?pmaster=1`;
  editorReady = editor.webContents.loadURL(editorURL).then(async () => {
    await editor.webContents.insertCSS(`
      .layout > .header, .layout > .footer, .layout > .main > .left, .layout .right-before, .layout .terminal { display: none !important; }
      .mask-wrapper .editor-wrapper { max-width: calc(100vw - 24px); box-sizing: border-box; }
    `);
    await editorCommand(() => new Promise((resolve, reject) => {
      const deadline = Date.now() + 30000;
      function check() {
        if (window.__pmasterReady) resolve();
        else if (Date.now() >= deadline) reject(new Error('笔记编辑器启动超时。'));
        else setTimeout(check, 60);
      }
      check();
    }));
    await pluginEditor.install();
  });
  void editorReady.catch(error => publish(error.message));
  return window.loadURL(shellURL);
}

async function start() {
  mkdirSync(profile, { recursive: true });
  if (compactTitlebar) {
    try {
      categorySameLevelOnly = JSON.parse(readFileSync(categorySortPreference, 'utf8')) !== false;
    } catch {
      // Use the default when no valid preference has been saved.
    }
  }
  legacyLibrary = openLibrary(path.join(profile, 'library.sqlite'));
  library = legacyLibrary;
  let workspaceError;
  try {
    const root = JSON.parse(readFileSync(workspacePreference, 'utf8'));
    if (root) library = openWorkspace(root);
  } catch (error) {
    if (error.code !== 'ENOENT' || error.path !== workspacePreference) workspaceError = error;
  }
  await startService();
  installCommands();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { id: 'file', label: '文件', submenu: [
      { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => void serialize(saveNote).catch(error => publish(error.message)) },
      { label: '关闭标签', accelerator: 'CmdOrCtrl+W', click: () => {
        if (activeId) void serialize(() => closeTab(activeId)).then(() => publish()).catch(error => publish(error.message));
      } },
      { type: 'separator' }, { label: '退出', role: 'quit' },
    ] },
    { id: 'edit', label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ]));
  await createWindow();
  if (workspaceError) publish('无法打开上次的工作目录。' + workspaceError.message);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  let shutdown;
  let shutdownComplete = false;
  app.on('will-quit', event => {
    if (shutdownComplete) return;
    event.preventDefault();
    shutdown ??= Promise.resolve().then(async () => {
      try {
        await Promise.allSettled([pluginHost?.dispose(), stopService?.()]);
      } finally {
        if (library !== legacyLibrary) library?.close();
        legacyLibrary?.close();
      }
    }).catch(console.error).finally(() => {
      shutdownComplete = true;
      app.quit();
    });
  });
  void app.whenReady().then(start).catch(error => {
    console.error(error);
    dialog.showErrorBox('MdAI', error.message);
    app.exit(1);
  });
}
