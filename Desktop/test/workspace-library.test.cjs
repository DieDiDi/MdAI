const assert = require('node:assert/strict');
const { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openLibrary } = require('../library.cjs');
const { openWorkspace, validName } = require('../workspace-library.cjs');

test('workspace imports independent copies, migrates the old tree and reopens after relocation', t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'mdai-workspace-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'copy');
  mkdirSync(root);
  const original = path.join(directory, '会议.md');
  writeFileSync(original, '# 原件');
  const legacy = openLibrary(path.join(directory, 'legacy.sqlite'));
  legacy.saveCategory({ name: '旧分类', parentId: null });
  const parent = legacy.snapshot().categories[0].id;
  legacy.saveCategory({ name: '空分类', parentId: parent });
  legacy.saveCategory({ id: parent, name: '旧分类', icon: 'star', color: 'blue' });
  legacy.addNotes([original], parent);
  const source = legacy.snapshot();
  legacy.close();
  const workspace = openWorkspace(root);
  assert.deepEqual(workspace.migrate(source), []);
  assert.deepEqual(workspace.migrate(source), []);
  assert.equal(workspace.snapshot().notes.length, 1);
  const [note] = workspace.snapshot().notes;
  const renamed = path.join(root, validName('周会'));
  renameSync(note.path, renamed);
  workspace.relocate(note.id, renamed);
  writeFileSync(renamed, '# 修改');
  assert.equal(workspace.importNotes([original], note.categoryId).added, 1);
  assert.equal(workspace.importNotes([original], note.categoryId).added, 1);
  assert.equal(workspace.importNotes([renamed], note.categoryId).added, 0);
  const created = path.join(root, validName('新建'));
  writeFileSync(created, '# 新建');
  const [createdId] = workspace.addNotes([created], note.categoryId).ids;
  workspace.removeNote(createdId);
  assert.equal(workspace.note(createdId).categoryId, null);
  assert.equal(readFileSync(original, 'utf8'), '# 原件');
  workspace.close();
  const moved = path.join(directory, 'another machine');
  cpSync(root, moved, { recursive: true });
  rmSync(path.join(moved, '会议.md'));
  writeFileSync(path.join(moved, '外部.md'), '# 外部添加');
  const restored = openWorkspace(moved);
  try {
    assert.deepEqual(restored.snapshot().notes.map(note => note.name).sort(),
      ['会议 (2).md', '周会.md', '外部.md', '新建.md'].sort());
    assert.equal(readFileSync(restored.note(note.id).path, 'utf8'), '# 修改');
    const categories = restored.snapshot().categories;
    assert.equal(categories.find(category => category.name === '空分类').parentId, note.categoryId);
    assert.equal(categories.find(category => category.id === note.categoryId).color, '#1971C2');
  } finally { restored.close(); }
});

test('workspace folder import preserves the directory and category hierarchy', t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'mdai-folders-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'Source');
  const file = path.join(source, 'Nested', 'note.md');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '# note');
  const root = path.join(directory, 'workspace');
  mkdirSync(root);
  const library = openWorkspace(root);
  try {
    const [id] = library.importNotes([file], null, [source]).ids;
    const note = library.note(id);
    assert.equal(note.path, path.join(root, 'Source', 'Nested', 'note.md'));
    const categories = library.snapshot().categories;
    const nested = categories.find(category => category.id === note.categoryId);
    assert.equal(nested.name, 'Nested');
    assert.equal(categories.find(category => category.id === nested.parentId).name, 'Source');
  } finally { library.close(); }
});
