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

test('moving a category preserves its notes and appearance and rejects invalid destinations', t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'mdai-category-move-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'workspace');
  mkdirSync(root);
  for (const open of [() => openLibrary(path.join(directory, 'legacy.sqlite')), () => openWorkspace(root)]) {
    const library = open();
    try {
      const add = (name, parentId, appearance = {}) => {
        library.saveCategory({ name, parentId, ...appearance });
        return library.snapshot().categories.find(category => category.name === name && category.parentId === parentId).id;
      };
      const project = add('项目', null, { icon: 'tools', color: 'blue' });
      const drafts = add('草稿', project);
      const archive = add('归档', null);
      const previous = add('以前的分类', archive);
      const note = path.join(library.root ?? directory, '笔记.md');
      writeFileSync(note, '# 内容');
      const [noteId] = library.addNotes([note], drafts).ids;
      assert.throws(() => library.moveCategory(project, drafts), /子分类/);
      const sameName = add('项目', archive);
      assert.throws(() => library.moveCategory(project, archive), /同名分类/);
      library.removeCategory(sameName);
      library.moveCategory(project, archive);
      library.saveCategory({ id: project, name: '当前项目', color: 'teal' });
      const categories = library.snapshot().categories;
      const moved = categories.find(category => category.id === project);
      assert.equal(moved.parentId, archive);
      assert.equal(moved.icon, library.root ? 'wrench.and.screwdriver' : 'tools');
      assert.equal(moved.color, library.root ? '#099268' : 'teal');
      assert.equal(moved.position, categories.find(category => category.id === previous).position + 1);
      assert.equal(categories.find(category => category.id === drafts).parentId, project);
      assert.equal(library.note(noteId).categoryId, drafts);
      library.moveCategory(drafts, null);
      assert.equal(library.snapshot().categories.find(category => category.id === drafts).parentId, null);
      assert.equal(library.note(noteId).categoryId, drafts);
    } finally { library.close(); }
  }
});
