const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { openLibrary, scanNotes } = require('../library.cjs');

test('folder import finds nested Markdown files and keeps original content', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'mdai-import-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const nested = path.join(folder, '新建 目录');
  const git = path.join(folder, '.git');
  await mkdir(nested);
  await mkdir(git);
  await writeFile(path.join(git, 'ignored.md'), 'ignored');
  await writeFile(path.join(nested, '笔记.MD'), '# original');
  await writeFile(path.join(folder, 'diagram.svg'), '<svg/>');
  const { files } = await scanNotes([folder, nested]);
  assert.deepEqual(files.map(file => path.basename(file)), ['笔记.MD']);
  assert.equal(await readFile(files[0], 'utf8'), '# original');
});

test('library deduplicates paths, moves categories and restores its SQLite index', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'mdai-library-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const database = path.join(folder, 'notes.sqlite');
  const file = path.join(folder, '笔记.md');
  await writeFile(file, 'untouched');
  const library = openLibrary(database);
  let noteId;
  try {
    library.saveCategory({ name: '资料', parentId: null });
    const parent = library.snapshot().categories[0];
    library.saveCategory({ name: '草稿', parentId: parent.id });
    const nested = library.snapshot().categories[1];
    const result = library.addNotes([file, file], nested.id);
    assert.equal(result.added, 1);
    assert.equal(result.ids[0], result.ids[1]);
    noteId = result.ids[0];
    library.removeCategory(parent.id);
    assert.equal(library.snapshot().categories[0].parentId, null);
    assert.equal(library.note(noteId).categoryId, nested.id);
    library.moveNote(noteId, null);
  } finally {
    library.close();
  }
  const reopened = openLibrary(database);
  try {
    assert.equal(reopened.note(noteId).categoryId, null);
    reopened.removeNote(noteId);
    assert.equal(reopened.snapshot().notes.length, 0);
    assert.equal(await readFile(file, 'utf8'), 'untouched');
  } finally {
    reopened.close();
  }
});
