const assert = require('node:assert/strict');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function until(message, condition, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  do {
    if (await condition()) return;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function exerciseWorkspace({ directory, shell, editor }) {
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
  const text = selector => editor(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
  const waitFile = (file, expected) => until(`Original file was not saved as ${expected}`, async () => (await readFile(file, 'utf8')).includes(expected));

  await press('#toggle-agent');
  await until('Agent toolbar did not reflect the open state', () => pressed('#toggle-agent'));
  await until('Agent did not open without a document', async () => (await text('.mdai-sidebar')).includes('打开笔记后使用 Agent'));

  let state = await command('save-category', { parentId: null, name: '测试分类' });
  state = await command('drop-files', [firstFile, secondFile], state.categories[0].id);
  assert.equal(state.notes.length, 2);
  await shell(`update(${JSON.stringify(state)})`);
  const first = state.notes.find(note => note.name === '笔记 A.md');
  const second = state.notes.find(note => note.name === '笔记 B.markdown');
  await press('.library-row[title$="笔记 A.md"]');
  await until('The first tab did not open', async () => (await command('snapshot')).activeId === first.id);

  const absolutePath = (root, relative) => editor(`window.ctx.doc.getAbsolutePath(${JSON.stringify({ repo: `__root__${root}`, path: relative })})`);
  assert.equal(await absolutePath('C:\\', '/目录/笔记.md'), 'C:/目录/笔记.md');
  assert.equal(await absolutePath('\\\\', '/server/share/笔记.md'), '//server/share/笔记.md');
  for (const mode of ['split', 'source', 'preview']) {
    await press(`[data-mode="${mode}"]`);
    await until(`The ${mode} view did not activate`, () => pressed(`[data-mode="${mode}"]`));
    const view = await editor('({ source: window.ctx.store.state.showEditor, preview: window.ctx.store.state.showView })');
    assert.deepEqual(view, { source: mode !== 'preview', preview: mode !== 'source' });
  }

  await press('#edit-mode');
  await until('The edit workspace did not activate', () => pressed('#edit-mode'));
  assert.equal(await shell('document.querySelector("#edit-mode").textContent.trim()'), '退出编辑');
  assert.equal(await shell('[...document.querySelectorAll("[data-mode]")].every(button => button.disabled)'), true);
  await until('The actual preview and source panes are missing or reversed', () => editor(`(() => {
    const workspace = document.querySelector('.newapp3-edit-mode');
    const preview = workspace?.querySelector('.preview');
    const source = workspace?.querySelector('.editor');
    return preview && source && preview.offsetWidth > 0 && source.offsetWidth > 0 &&
      preview.getBoundingClientRect().left < source.getBoundingClientRect().left;
  })()`));
  await until('The active filename was not shown in the workbench', async () => (await text('.newapp3-source-heading')).includes('笔记 A.md'));
  await editor('window.ctx.editor.getEditor().getModel().setValue("# 手动编辑成功\\n")');
  await until('Live preview did not update', async () => (await text('.newapp3-preview-body')).includes('手动编辑成功'));
  await press('#save-note');
  await waitFile(firstFile, '手动编辑成功');
  console.log('Edit workspace entered, preview updated, and manual edit saved to the original Markdown file.');

  await until('Agent composer does not show the current note', async () => (await text('.mdai-reference')).includes('笔记 A.md'));
  await editor(`(() => {
    const input = document.querySelector('.mdai-composer textarea');
    input.value = '修改第一行标题';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until('The Agent send button did not become enabled', () => editor('!document.querySelector(".mdai-send")?.disabled && !!document.querySelector(".mdai-send")'));
  await editor('document.querySelector(".mdai-send").click()');
  try {
    await until('No completed Agent response', async () => (await text('.mdai-assistant')).includes('测试 Agent 已修改当前笔记。') &&
      await editor('!document.querySelector(".mdai-progress")'), 30_000);
  } catch (error) {
    throw new Error(`${error.message}. ${await text('.mdai-sidebar')}`, { cause: error });
  }
  assert.match(await text('.mdai-commit'), /已修改/);
  assert.match(await editor('window.ctx.editor.getEditor().getModel().getValue()'), /Agent 修改成功/);
  await press('#save-note');
  await waitFile(firstFile, 'Agent 修改成功');
  if (process.platform === 'win32') await verifyCredentialStorage(editor);
  console.log('Agent responded in the real sidebar, read and edited the note through MCP, and the edit was saved.');

  await press('#toggle-agent');
  await until('Agent sidebar could not be closed', async () => !await pressed('#toggle-agent'));
  await press('.library-row[title$="笔记 B.markdown"]');
  try {
    await until('Switching notes dropped edit mode or kept the previous title', async () =>
      await pressed('#edit-mode') && (await text('.newapp3-source-heading')).includes('笔记 B.markdown'));
  } catch (error) {
    const diagnostic = await shell(`({ message: document.querySelector('#status').textContent, activeId: state.activeId, editMode: state.editMode })`);
    throw new Error(`${error.message}. ${JSON.stringify(diagnostic)}`, { cause: error });
  }
  assert.equal((await command('snapshot')).tabs.length, 2);
  await press('#edit-mode');
  await until('Exiting edit mode did not restore the second tab display', async () =>
    !await pressed('#edit-mode') && await pressed('[data-mode="source"]') && !await editor('!!document.querySelector(".newapp3-edit-mode")'));
  state = await command('close-tab', second.id);
  assert.equal(state.activeId, first.id);
  assert.equal(state.activeMode, 'preview');
  assert.equal(state.tabs.length, 1);
  assert.equal(await readFile(secondFile, 'utf8'), '# 第二篇\n');
  console.log('Tab switching, edit mode exit, and per-tab view restoration verified.');
}

async function verifyCredentialStorage(editor) {
  const report = await editor(`(async () => {
    const call = async (method, args) => {
      const response = await fetch('/api/newapp3-codex', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NewApp3-Codex': window.__newApp3CodexToken },
        body: JSON.stringify({ method, ...args }),
      });
      const body = await response.json();
      if (!response.ok || body.error) throw new Error(body.error?.message ?? String(response.status));
      return body.result;
    };
    const agentId = 'codex';
    await call('setAgentApiKey', { agentId, key: 'mdai-windows-test-credential' });
    const saved = await call('hasAgentApiKey', { agentId });
    await call('setAgentApiKey', { agentId, key: null });
    const removed = await call('hasAgentApiKey', { agentId });
    return { saved, removed };
  })()`);
  assert.deepEqual(report, { saved: true, removed: false });
}

module.exports = { exerciseWorkspace };
