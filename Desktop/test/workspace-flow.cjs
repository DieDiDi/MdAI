const assert = require('node:assert/strict');
const { access, readFile, realpath, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function until(message, condition, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await condition();
    if (result) return result;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(message);
}

function isPluginPage(id, url, title) {
  if (!url.startsWith('http://127.0.0.1:') || new URL(url).searchParams.has('pmaster')) return false;
  if (id === 'notes-scripts') return title === '笔记脚本';
  return id === 'notes-agent' && title === 'MdAI 笔记 Agent';
}

async function pluginBridge(panel, method, params) {
  const expression = `window.webkit.messageHandlers.notesPlugin.postMessage(${JSON.stringify({ method, params })})`;
  if (!['getActiveDocument', 'getSelection'].includes(method)) return panel(expression);
  // The original Agent pane polls the context while the smoke test reads the same bridge.
  const { value } = await until(`The host did not complete ${method}`, async () => {
    try { return { value: await panel(expression) }; }
    catch (error) { if (!error.message.includes('请等上一个插件操作完成')) throw error; }
  });
  return value;
}

async function exerciseWorkspace({ directory, shell, editor, pluginPage, sendInput }) {
  const firstFile = path.join(directory, '笔记 A.md');
  const secondFile = path.join(directory, '笔记 B.markdown');
  await writeFile(firstFile, '# 旧内容\n');
  await writeFile(secondFile, '# 第二篇\n');
  const command = (...args) => shell(`window.workspace.command(...${JSON.stringify(args)})`);
  const press = async selector => {
    await until(`Workspace did not become ready for ${selector}`, () => shell('!busy'));
    await shell(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const pressed = selector => shell(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-pressed') === 'true'`);
  const editorText = selector => editor(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const waitFile = (file, expected) => until(`Original file was not saved as ${expected}`, async () => {
    try { return (await readFile(file, 'utf8')).includes(expected); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  });

  if (process.platform === 'win32') {
    const titlebar = await shell(`(() => {
      const bar = document.querySelector('#window-bar');
      return {
        visible: !bar.hidden && bar.getBoundingClientRect().height > 0,
        toolbar: Boolean(bar.querySelector('.toolbar')),
        tabs: Boolean(bar.querySelector('#tabs')),
        applicationMenu: Boolean(bar.querySelector('#application-menu')),
        workspaceMenu: Boolean(bar.querySelector('#workspace-menu')),
        filter: Boolean(document.querySelector('#filter')),
        splitMode: Boolean(bar.querySelector('[data-mode="split"]')),
        sameLevel: document.querySelector('#same-level-sort').checked,
      };
    })()`);
    assert.deepEqual(titlebar, {
      visible: true, toolbar: true, tabs: true, applicationMenu: true, workspaceMenu: true,
      filter: false, splitMode: false, sameLevel: true,
    });
  }
  assert.equal(await shell('document.querySelector("#toggle-agent") === null'), true);
  await until('The two original plugin icons did not load', () => shell(`['#plugin-notes-agent', '#plugin-notes-scripts'].every(id => !document.querySelector(id).hidden)`));
  const railInside = await shell(`(() => {
    const rail = document.querySelector('#plugin-rail').getBoundingClientRect();
    const notes = document.querySelector('#sidebar').getBoundingClientRect();
    return rail.left === notes.right && rail.width > 0;
  })()`);
  assert.equal(railInside, true);
  await press('#plugin-notes-agent');
  await until('Notes Agent did not open on the left', () => pressed('#plugin-notes-agent'));
  const agent = await pluginPage('notes-agent');
  const agentBody = `document.querySelector('#agent-panel')?.shadowRoot`;
  await until('Notes Agent original composer did not load', () => agent(`!!${agentBody}?.querySelector('textarea.cin')`));
  assert.deepEqual(await pluginBridge(agent, 'getActiveDocument'), { document: null });
  await press('#plugin-notes-scripts');
  await until('Notes Scripts did not open on the right', () => pressed('#plugin-notes-scripts'));
  const scripts = await pluginPage('notes-scripts');
  await until('The script commands did not load', () => scripts('!!document.querySelector(\'button[aria-label="加粗"]\')'));
  assert.equal(await scripts('Boolean(document.querySelector("#script-search"))'), true);
  assert.equal(await scripts(`(async () => {
    const response = await fetch('/api/favorites', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '["bold"]',
    });
    if (!response.ok) throw new Error('Favorites save returned ' + response.status);
    const saved = await (await fetch('/api/favorites')).json();
    return saved.favorites?.includes('bold');
  })()`), true);
  assert.equal(await shell("document.querySelector('#left-plugin strong').textContent"), '笔记 Agent');
  assert.equal(await shell("document.querySelector('#right-plugin strong').textContent"), '笔记脚本');

  let state = await command('save-category', { parentId: null, name: '测试分类' });
  const categoryId = state.categories[0].id;
  if (process.platform === 'win32') {
    state = await command('save-category', { parentId: null, name: '目标分类', icon: 'tools', color: 'yellow' });
    const targetId = state.categories.find(item => item.name === '目标分类').id;
    state = await command('save-category', { parentId: categoryId, name: '拖动分类' });
    const draggedId = state.categories.find(item => item.name === '拖动分类').id;
    await shell('update(' + JSON.stringify(state) + ')');
    const drag = (source, target, fraction = 0.5) => shell('(' + ((source, target, fraction) => {
      const from = document.querySelector('[data-category="' + source + '"]');
      const to = document.querySelector('[data-category="' + target + '"]');
      const dataTransfer = new DataTransfer();
      const { top, height } = to.getBoundingClientRect();
      const options = { bubbles: true, cancelable: true, dataTransfer, clientY: top + height * fraction };
      from.dispatchEvent(new DragEvent('dragstart', options));
      to.dispatchEvent(new DragEvent('dragover', options));
      const insertion = to.dataset.categoryInsert ?? null;
      to.dispatchEvent(new DragEvent('drop', options));
      from.dispatchEvent(new DragEvent('dragend', options));
      return insertion;
    }).toString() + ')(...' + JSON.stringify([source, target, fraction]) + ')');
    assert.equal(await drag(targetId, categoryId, 0.1), 'before');
    await until('The category did not move before its peer', async () => {
      const { categories } = await command('snapshot');
      return categories.find(item => item.id === targetId).position < categories.find(item => item.id === categoryId).position;
    });
    assert.equal(await drag(draggedId, targetId), null);
    assert.equal((await command('snapshot')).categories.find(item => item.id === draggedId).parentId, categoryId);
    await press('#same-level-sort');
    await until('The sort switch did not allow changing levels', async () => (await command('snapshot')).categorySameLevelOnly === false);
    assert.equal(await drag(draggedId, targetId), 'inside');
    await until('The category did not move into the target', async () =>
      (await command('snapshot')).categories.find(item => item.id === draggedId).parentId === targetId);
    await press('#same-level-sort');
    await until('The sort switch did not restore the limit', async () => (await command('snapshot')).categorySameLevelOnly === true);
  }
  state = await command('drop-files', [firstFile, secondFile], categoryId);
  assert.equal(state.notes.length, 2);
  await shell(`update(${JSON.stringify(state)})`);
  const first = state.notes.find(note => note.name === '笔记 A.md');
  const second = state.notes.find(note => note.name === '笔记 B.markdown');
  await press('.library-row[title$="笔记 A.md"]');
  await until('The first tab did not open', async () => (await command('snapshot')).activeId === first.id);
  assert.equal((await command('snapshot')).activeMode, 'preview');

  const absolutePath = (root, relative) => editor(`window.ctx.doc.getAbsolutePath(${JSON.stringify({ repo: `__root__${root}`, path: relative })})`);
  assert.equal(await absolutePath('C:\\', '/目录/笔记.md'), 'C:/目录/笔记.md');
  assert.equal(await absolutePath('\\\\', '/server/share/笔记.md'), '//server/share/笔记.md');
  const viewModes = process.platform === 'win32' ? ['source', 'preview'] : ['split', 'source', 'preview'];
  for (const mode of viewModes) {
    await press(`[data-mode="${mode}"]`);
    await until(`The ${mode} view did not activate`, () => pressed(`[data-mode="${mode}"]`));
    const view = await editor('({ source: window.ctx.store.state.showEditor, preview: window.ctx.store.state.showView })');
    assert.deepEqual(view, { source: mode !== 'preview', preview: mode !== 'source' });
  }
  await press('#edit-mode');
  await until('The edit workspace did not activate', () => pressed('#edit-mode'));
  assert.equal(await shell('document.querySelector("#edit-mode").textContent.trim()'), '退出编辑');
  assert.equal(await shell('[...document.querySelectorAll("[data-mode]")].every(button => button.disabled)'), true);
  await until('The preview and source panes are missing or reversed', () => editor(`(() => {
    const workspace = document.querySelector('.newapp3-edit-mode');
    const preview = workspace?.querySelector('.preview');
    const source = workspace?.querySelector('.editor');
    return preview && source && preview.offsetWidth > 0 && source.offsetWidth > 0 &&
      preview.getBoundingClientRect().left < source.getBoundingClientRect().left;
  })()`));
  await until('The active filename was not shown in edit mode', async () => (await editorText('.newapp3-source-heading')).includes('笔记 A.md'));
  await editor(`(() => {
    const editor = window.ctx.editor.getEditor();
    editor.getModel().setValue(${JSON.stringify('# 手动编辑成功\n\n格式文本\n\n预览定位样例\n')});
    editor.focus();
    editor.setSelection({startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 5});
  })()`);
  await until('Live preview did not update', async () => (await editorText('.newapp3-preview-body')).includes('手动编辑成功'));
  const liveContext = await until('The notes plugin could not capture unsaved source selection', async () => {
    const { document } = await pluginBridge(agent, 'getActiveDocument');
    return document?.selection === '格式文本' && document.editableSelection && document;
  });
  assert.match(liveContext.text, /手动编辑成功/);
  await scripts(`document.querySelector('button[aria-label="加粗"]').click()`);
  await until('The original format button did not edit Monaco', () => editor(`window.ctx.editor.getEditor().getModel().getValue().includes('**格式文本**')`));
  await until('The script did not report a successful edit', () => scripts("document.querySelector('#status').textContent.includes('已应用')"));
  await press('#save-note');
  await waitFile(firstFile, '**格式文本**');
  console.log('The two original rail plugins coexist with edit mode, and a script formatted and saved the original file.');

  const previewLine = await editor(`(() => {
    const surface = window.ctx.view.getViewDom();
    const paragraph = [...surface.querySelectorAll('p')].find(node => node.textContent === '预览定位样例');
    if (!paragraph) throw new Error('Missing live preview text');
    paragraph.scrollIntoView({ block: 'center' });
    const walker = paragraph.ownerDocument.createTreeWalker(paragraph, 4);
    let text;
    do { text = walker.nextNode(); } while (text && !text.data.includes('预览定位样例'));
    if (!text) throw new Error('Missing preview text node');
    const offset = text.data.indexOf('预览定位样例');
    const range = paragraph.ownerDocument.createRange();
    range.setStart(text, offset);
    range.setEnd(text, offset + '预览定位样例'.length);
    const box = range.getBoundingClientRect();
    if (box.width <= 1) throw new Error('The preview selection is not visible');
    const frame = paragraph.ownerDocument.defaultView.frameElement?.getBoundingClientRect();
    window.__mdaiTestPreviewEvents = [];
    for (const type of ['pointerdown', 'pointerup']) paragraph.ownerDocument.addEventListener(type, event => {
      window.__mdaiTestPreviewEvents.push({ type, target: event.target.nodeName, within: event.composedPath().includes(surface),
        selection: paragraph.ownerDocument.getSelection()?.toString() });
    }, { once: true, capture: true });
    return { left: (frame?.left ?? 0) + box.left + 0.2, right: (frame?.left ?? 0) + box.right - 0.2,
      y: (frame?.top ?? 0) + box.top + box.height / 2 };
  })()`);
  await sendInput({ type: 'mousePressed', x: previewLine.left, y: previewLine.y, button: 'left', buttons: 1, clickCount: 1 });
  await sendInput({ type: 'mouseMoved', x: previewLine.right, y: previewLine.y, button: 'left', buttons: 1 });
  await sendInput({ type: 'mouseReleased', x: previewLine.right, y: previewLine.y, button: 'left', buttons: 0, clickCount: 1 });
  try {
    await until('The Agent did not receive the preview selection', async () => {
      const { document } = await pluginBridge(agent, 'getActiveDocument');
      return document?.selectionSource === 'preview' && document.selection?.trim() === '预览定位样例';
    });
  } catch (error) {
    const diagnostic = await editor(`(() => {
      const root = window.ctx.view.getViewDom();
      const owner = root.ownerDocument;
      const selection = owner.getSelection();
      const frame = owner.defaultView.frameElement;
      const snapshot = window.__mdaiPluginEditor.snapshot(window.ctx.store.state.currentFile.absolutePath, false);
      return { root: root.nodeName, selected: selection?.toString(), rangeCount: selection?.rangeCount,
        ownerFocused: owner.hasFocus(), current: document.activeElement?.nodeName, frame: frame?.nodeName,
        selectionSource: snapshot?.selectionSource, selection: snapshot?.selection,
        events: window.__mdaiTestPreviewEvents, hit: document.elementFromPoint(${previewLine.left}, ${previewLine.y})?.nodeName };
    })()`);
    throw new Error(`${error.message}. ${JSON.stringify({ previewLine, ...diagnostic })}`, { cause: error });
  }
  const previewTarget = await pluginBridge(agent, 'getSelection', { scope: 'selection' });
  assert.equal(previewTarget.text, '预览定位样例');
  await editor(`(() => {
    window.ctx.view.getViewDom()?.ownerDocument.getSelection()?.removeAllRanges();
    const editor = window.ctx.editor.getEditor();
    editor.focus();
    editor.setPosition({lineNumber: 1, column: 1});
  })()`);
  await until('The Agent scope control did not enable the active note', () =>
    agent(`!!${agentBody}.querySelector('select.cscope__select:not(:disabled)')`));
  await agent(`(() => {
    const root = ${agentBody};
    const scope = root.querySelector('select.cscope__select');
    scope.value = 'document';
    scope.dispatchEvent(new Event('change', { bubbles: true }));
    const input = root.querySelector('textarea.cin');
    input.value = '修改当前笔记的标题';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until('The Notes Agent send button did not become enabled', () => agent(`!!${agentBody}.querySelector('button.send:not(:disabled)')`));
  await agent(`${agentBody}.querySelector('button.send').click()`);
  try {
    await until('No completed Notes Agent response', () => agent(`!!${agentBody}.querySelector('.zmc')?.textContent.includes('测试 Agent 已修改当前笔记。') && !${agentBody}.querySelector('.send--stop')`), 35_000);
  } catch (error) {
    throw new Error(`${error.message}. ${(await agent(`${agentBody}.textContent`)).slice(-2000)}`, { cause: error });
  }
  assert.match(await editor('window.ctx.editor.getEditor().getModel().getValue()'), /Agent 修改成功/);
  await press('#save-note');
  await waitFile(firstFile, 'Agent 修改成功');
  console.log('Notes Agent received source and preview context, replied, and saved an authorized edit.');

  await press('.library-row[title$="笔记 B.markdown"]');
  await until('Switching notes dropped edit mode or kept the previous title', async () =>
    await pressed('#edit-mode') && (await editorText('.newapp3-source-heading')).includes('笔记 B.markdown'));
  assert.equal((await command('snapshot')).tabs.length, 2);
  await press('#edit-mode');
  await until('Exiting edit mode did not restore the second tab display', async () =>
    !await pressed('#edit-mode') && await pressed('[data-mode="preview"]') && !await editor('!!document.querySelector(".newapp3-edit-mode")'));
  state = await command('close-tab', second.id);
  assert.equal(state.activeId, first.id);
  assert.equal(state.activeMode, 'preview');
  assert.equal(await readFile(secondFile, 'utf8'), '# 第二篇\n');

  const created = path.join(directory, '脚本新建.md');
  assert.equal((await pluginBridge(scripts, 'getSettings')).directory, await realpath(directory));
  await scripts(`(() => {
    document.querySelector('#toggle-create').click();
    document.querySelector('#note-title').value = '脚本新建';
    document.querySelector('#create-note').requestSubmit();
  })()`);
  await waitFile(created, '# 脚本新建');
  await until('The new note was not registered and opened', async () => {
    const state = await command('snapshot');
    return state.notes.some(note => note.id === state.activeId && note.name === '脚本新建.md');
  });
  await assert.rejects(pluginBridge(scripts, 'createNote', { title: '脚本新建', markdown: 'Unexpected overwrite' }), /已有/);
  assert.match(await readFile(created, 'utf8'), /# 脚本新建/);
  await press('#plugin-notes-scripts');
  await until('The script pane did not hide', async () => !await pressed('#plugin-notes-scripts'));
  assert.equal(await pressed('#plugin-notes-agent'), true);
  await press('#plugin-notes-agent');
  await until('The notes Agent pane did not hide', async () => !await pressed('#plugin-notes-agent'));
  console.log('Switching tabs, restoring the view, script-based creation, duplicate protection, and independent panel hiding verified.');
}

async function exerciseDirectory({ directory, shell, editor, pluginPage }) {
  const root = await realpath(path.join(directory, 'Workspace'));
  const original = path.join(directory, '会议.md');
  await writeFile(original, '# 原件\n');
  const command = (...args) => shell(`window.workspace.command(...${JSON.stringify(args)})`);
  const press = selector => shell(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const respondWithName = async (selector, name) => {
    await press(selector);
    await until('The file name dialog did not open', () => shell("document.querySelector('#note-name-dialog').open"));
    await shell(`document.querySelector('#note-name').value = ${JSON.stringify(name)}`);
    await press('#note-name-dialog [value="save"]');
  };

  assert.equal((await command('snapshot')).workspace, root);
  await respondWithName('#new-note', '新建');
  await until('The new note did not open', async () => (await command('snapshot')).tabs[0]?.name === '新建.md');
  const category = (await command('save-category', { parentId: null, name: '资料' })).categories[0];
  const state = await command('drop-files', [original], category.id);
  await shell(`update(${JSON.stringify(state)})`);
  await press('.library-row[title$="会议.md"]');
  await until('The imported copy did not open', async () => {
    const snapshot = await command('snapshot');
    return snapshot.notes.some(note => note.name === '会议.md' && note.id === snapshot.activeId);
  });
  await press('#edit-mode');
  await until('The workspace copy did not enter edit mode', () => shell("document.querySelector('#edit-mode').getAttribute('aria-pressed') === 'true'"));
  await editor("window.ctx.editor.getEditor().getModel().setValue('# 库内编辑\\n')");
  await press('#save-note');
  await until('The editor did not save the copy', async () => (await readFile(path.join(root, '会议.md'), 'utf8')).includes('库内编辑'));
  await respondWithName('#rename-note', '周会');
  await until('Rename did not update the active document', async () => {
    const snapshot = await command('snapshot');
    return snapshot.tabs.some(tab => tab.id === snapshot.activeId && tab.name === '周会.md');
  });
  assert.match(await readFile(path.join(root, '周会.md'), 'utf8'), /库内编辑/);
  assert.equal(await readFile(original, 'utf8'), '# 原件\n');

  await press('#plugin-notes-scripts');
  const scripts = await pluginPage('notes-scripts');
  await until('The scripts plugin did not load', () => scripts("Boolean(window.webkit?.messageHandlers?.notesPlugin)"));
  assert.equal((await pluginBridge(scripts, 'getSettings')).directory, root);
  await pluginBridge(scripts, 'createNote', { title: '脚本新建' });
  assert.match(await readFile(path.join(root, '脚本新建.md'), 'utf8'), /脚本新建/);
  await press('#delete-note');
  await until('Delete confirmation did not open', () => shell("document.querySelector('#confirm-dialog').open"));
  await press('#confirm-dialog [value="save"]');
  await until('The app did not trash the file', async () => {
    const snapshot = await command('snapshot');
    return !snapshot.notes.some(note => note.name === '脚本新建.md');
  });
  await assert.rejects(access(path.join(root, '脚本新建.md')), { code: 'ENOENT' });
  assert.equal(await readFile(original, 'utf8'), '# 原件\n');
  console.log('Workspace creation, copy import, editor save, rename, plugin creation and system trash verified.');
}

module.exports = { exerciseWorkspace, exerciseDirectory, isPluginPage, until };
