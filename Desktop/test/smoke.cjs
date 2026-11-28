const { app } = require('electron');
const assert = require('node:assert/strict');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function smoke(browser) {
  const directory = process.env.MDAI_SMOKE_DIRECTORY;
  const firstFile = path.join(directory, '笔记 A.md');
  const secondFile = path.join(directory, '笔记 B.markdown');
  await writeFile(firstFile, '# 旧内容\n');
  await writeFile(secondFile, '# 第二篇\n');
  const command = (name, ...args) => browser.webContents.executeJavaScript(
    `window.workspace.command(...${JSON.stringify([name, ...args])})`);

  let state = await command('save-category', { parentId: null, name: '测试分类' });
  const categoryId = state.categories[0].id;
  state = await command('drop-files', [firstFile, secondFile], categoryId);
  assert.equal(state.notes.length, 2);
  const first = state.notes.find(note => note.name === '笔记 A.md');
  const second = state.notes.find(note => note.name === '笔记 B.markdown');
  state = await command('open-note', first.id);
  assert.equal(state.activeId, first.id);
  console.log('Imported and opened two Markdown files.');

  const editor = browser.contentView.children.find(child => child.webContents && child.webContents !== browser.webContents).webContents;
  const absolutePath = (root, relative) => editor.executeJavaScript(`window.ctx.doc.getAbsolutePath(${JSON.stringify({ repo: `__root__${root}`, path: relative })})`);
  assert.equal(await absolutePath('C:\\', '/目录/笔记.md'), 'C:/目录/笔记.md');
  assert.equal(await absolutePath('\\\\', '/server/share/笔记.md'), '//server/share/笔记.md');
  console.log('Validated drive-letter and UNC paths.');
  await editor.executeJavaScript(`window.ctx.editor.getEditor().getModel().setValue('# 保存成功\\n')`);
  for (let attempts = 0; attempts < 30; attempts++) {
    if (await editor.executeJavaScript(`window.ctx.store.state.currentContent.includes('保存成功')`)) break;
    await delay(50);
  }
  await command('save-note');
  assert.match(await readFile(firstFile, 'utf8'), /保存成功/);
  console.log('Saved the edited note to its original file.');

  for (const mode of ['preview', 'split', 'source']) {
    state = await command('set-mode', mode);
    assert.equal(state.activeMode, mode);
    const view = await editor.executeJavaScript('({ source: window.ctx.store.state.showEditor, preview: window.ctx.store.state.showView })');
    assert.deepEqual(view, { source: mode !== 'preview', preview: mode !== 'source' });
  }
  state = await command('open-note', second.id);
  assert.equal(state.activeId, second.id);
  assert.equal(state.tabs.length, 2);
  state = await command('close-tab', second.id);
  assert.equal(state.activeId, first.id);
  assert.equal(state.tabs.length, 1);
  await writeFile(path.join(directory, 'verified.txt'), process.platform);
  app.quit();
}

app.once('browser-window-created', (_event, browser) => {
  browser.webContents.once('did-finish-load', () => {
    void smoke(browser).catch(error => {
      console.error(error);
      app.exit(1);
    });
  });
});
require('./main.cjs');
