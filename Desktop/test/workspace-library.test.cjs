const assert = require('node:assert/strict');
const { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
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

test('imported Markdown keeps working with its attachments after the workspace moves', t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'mdai-attachments-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'original');
  const root = path.join(directory, 'workspace');
  mkdirSync(path.join(source, 'img'), { recursive: true });
  mkdirSync(path.join(source, 'other'));
  mkdirSync(root);
  const note = path.join(source, 'draft.md');
  const pdf = path.join(source, 'a (1).pdf');
  const original = [
    '![图](img/pic.png "caption")', '[other](other/pic.png)', '[PDF][ref]',
    '[ref]: <' + pathToFileURL(pdf).href + '#page=2> "title"',
    '<img alt="图" src="img/pic.png">', '![[img/pic.png|图]]',
    '[missing](absent.pdf)', '![net](https://example.org/a.png)', '[section](#toc)',
    '`![sample](code.png)`', '~~~md', '![sample](code.png)', '~~~',
  ].join('\r\n');
  writeFileSync(note, original);
  writeFileSync(pdf, 'PDF');
  writeFileSync(path.join(source, 'img/pic.png'), 'first');
  writeFileSync(path.join(source, 'other/pic.png'), 'second');
  writeFileSync(path.join(source, 'code.png'), 'code only');
  mkdirSync(path.join(root, 'draft.assets'));
  writeFileSync(path.join(root, 'draft.assets/pic.png'), 'existing');
  const library = openWorkspace(root);
  try { library.importNotes([note], null); } finally { library.close(); }
  assert.equal(readFileSync(note, 'utf8'), original);
  rmSync(source, { recursive: true });
  const moved = path.join(directory, 'moved');
  renameSync(root, moved);
  assert.equal(readFileSync(path.join(moved, 'draft.assets/pic.png'), 'utf8'), 'existing');
  const text = readFileSync(path.join(moved, 'draft.md'), 'utf8');
  const lines = text.split('\r\n');
  const image = lines[0].match(/^!\[图\]\((\S+) "caption"\)$/)[1];
  const other = lines[1].match(/^\[other\]\(([^)]+)\)$/)[1];
  const document = lines[3].match(/^\[ref\]: <([^>]+)#page=2> "title"$/)[1];
  for (const [link, content] of [[image, 'first'], [other, 'second'], [document, 'PDF']]) {
    assert.equal(readFileSync(path.join(moved, decodeURIComponent(link)), 'utf8'), content);
  }
  assert.equal(lines[4], '<img alt="图" src="' + image + '">');
  assert.equal(lines[5], '![[' + image + '|图]]');
  assert.deepEqual(lines.slice(6), original.split('\r\n').slice(6));
  assert.equal(readdirSync(path.dirname(path.join(moved, decodeURIComponent(image)))).length, 3);
});

test('folder imports resolve links to other selected notes and share a referenced attachment', t => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'mdai-linked-folder-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'notes');
  const root = path.join(directory, 'workspace');
  mkdirSync(path.join(source, 'nested'), { recursive: true });
  mkdirSync(path.join(root, 'notes'), { recursive: true });
  const first = path.join(source, 'index.md');
  const second = path.join(source, 'nested/note.md');
  writeFileSync(path.join(source, 'figure.png'), 'pixels');
  writeFileSync(first, '[note](nested/note.md) ![](figure.png)');
  writeFileSync(second, '![](../figure.png)');
  const library = openWorkspace(root);
  try {
    const { ids } = library.importNotes([first, second], null, [source]);
    const notes = ids.map(id => library.note(id).path);
    const texts = notes.map(file => readFileSync(file, 'utf8'));
    assert.ok(texts[0].includes('[note](nested/note.md)'));
    const targets = texts.map((text, i) => path.resolve(path.dirname(notes[i]),
      decodeURIComponent(text.match(/!\[\]\(([^)]+)\)/)[1])));
    assert.equal(targets[0], targets[1]);
    assert.equal(readFileSync(targets[0], 'utf8'), 'pixels');
    assert.ok(targets[0].startsWith(root + path.sep));
  } finally { library.close(); }
});
