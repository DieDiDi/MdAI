const assert = require('node:assert/strict');
const test = require('node:test');
const { createContext, runInContext } = require('node:vm');
const { createPluginEditor } = require('../plugin-editor.cjs');

class Range {
  constructor(startLine, startColumn, endLine, endColumn) {
    this.start = { lineNumber: startLine, column: startColumn };
    this.end = { lineNumber: endLine, column: endColumn };
  }
  getStartPosition() { return this.start; }
  getEndPosition() { return this.end; }
  isEmpty() { return this.start.lineNumber === this.end.lineNumber && this.start.column === this.end.column; }
}

async function fixture(initialText = 'Hello, note') {
  const note = { id: 'note-a', path: '/notes/First note.md', name: 'First note.md' };
  const doc = { absolutePath: note.path, repo: '__root__/', path: '/notes/First note.md', contentHash: 'disk', status: 'loaded' };
  const state = { currentFile: doc, showEditor: true, showView: false, inComposition: false };
  let activeNote = note;
  let text = initialText;
  let version = 1;
  let selection = [new Range(1, 1, 1, 6)];
  let undoStops = 0;
  let diskHash = 'disk';
  let readDisk = async () => ({ writeable: true, hash: diskHash });
  let viewDom;
  let renderEnv;
  const hooks = new Map();
  const model = {
    id: 'model-a', uri: { toString: () => `file://${note.path}` }, isDisposed: () => false,
    getValue: () => text, getVersionId: () => version, getEOL: () => '\r\n',
    getLineCount: () => text.split(/\r?\n/).length,
    getLineMaxColumn: line => text.split(/\r?\n/)[line - 1].length + 1,
    getOffsetAt: ({ lineNumber, column }) => {
      const lines = text.split('\r\n').slice(0, lineNumber - 1);
      return lines.reduce((sum, line) => sum + line.length + 2, 0) + column - 1;
    },
    getPositionAt: offset => {
      const lines = text.slice(0, offset).split('\r\n');
      return { lineNumber: lines.length, column: lines.at(-1).length + 1 };
    },
    getValueInRange: range => text.slice(model.getOffsetAt(range.start), model.getOffsetAt(range.end)),
    getFullModelRange: () => {
      const last = model.getPositionAt(text.length);
      return new Range(1, 1, last.lineNumber, last.column);
    },
  };
  const listening = () => ({ dispose() {} });
  const editor = {
    getModel: () => model, getOption: () => false, getSelections: () => selection,
    getPosition: () => selection[0]?.end, hasTextFocus: () => false, focus() {},
    onDidFocusEditorText: listening, onDidChangeCursorSelection: listening, onDidChangeModel: listening, onDidChangeModelContent: listening,
    pushUndoStop: () => { undoStops++; },
    executeEdits: (_source, [{ range, text: replacement }], resultSelection) => {
      text = text.slice(0, model.getOffsetAt(range.start)) + replacement + text.slice(model.getOffsetAt(range.end));
      version++;
      selection = resultSelection();
      return true;
    },
  };
  const ctx = {
    store: { state }, args: { DOM_ATTR_NAME: { SOURCE_LINE_START: 'data-first', SOURCE_LINE_END: 'data-last' } },
    doc: { isMarkdownFile: () => true, toUri: file => `file://${file.absolutePath}` },
    editor: { isDefault: () => true, getEditor: () => editor,
      getMonaco: () => ({ Range, Selection: Range, editor: { EditorOption: { readOnly: 'readOnly' } } }) },
    api: { readFile: (...args) => readDisk(...args) },
    view: { getViewDom: () => viewDom, getRenderEnv: () => renderEnv, getRenderIframe: async () => ({}) },
    registerHook: (name, cb) => { hooks.set(name, cb); },
  };
  const document = { activeElement: null };
  const sandbox = createContext({ window: { ctx }, document, setTimeout, clearTimeout });
  let focused = 0;
  const plugin = createPluginEditor({
    async editorCommand(fn, ...args) {
      return structuredClone(await runInContext(`(${fn})(...${JSON.stringify(args)})`, sandbox));
    },
    getActiveNote: () => activeNote,
    focusEditor: () => { focused++; },
  });
  await plugin.install();

  return {
    plugin, state, doc,
    get text() { return text; },
    get undoStops() { return undoStops; },
    get focused() { return focused; },
    changeDiskHash(hash) { diskHash = hash; },
    select(start, end) { selection = [new Range(1, start, 1, end)]; },
    changeActive(next) { activeNote = next; },
    deferDisk(read) { readDisk = read; },
    preview(rendered, start, end) {
      state.showEditor = false;
      state.showView = true;
      const node = { nodeType: 3, data: rendered };
      const range = { startContainer: node, endContainer: node, startOffset: start, endOffset: end,
        collapsed: false, intersectsNode: test => test === node, toString: () => rendered.slice(start, end) };
      const frame = {};
      const ownerDocument = {
        addEventListener() {}, removeEventListener() {}, hasFocus: () => true, defaultView: { frameElement: frame },
        getSelection: () => ({ rangeCount: 1, toString: range.toString, getRangeAt: () => range }),
        createTreeWalker: () => { let next = node; return { nextNode() { const result = next; next = null; return result; } }; },
      };
      const block = { tagName: 'P', ownerDocument, matches: () => true,
        getAttribute: name => name === 'data-first' ? '1' : '2' };
      node.parentElement = block;
      block.closest = () => block;
      viewDom = { ownerDocument, getRootNode: () => ownerDocument, contains: value => value === node || value === block };
      renderEnv = { file: doc, source: text.replace(/\r\n/g, '\n') };
      document.activeElement = frame;
      hooks.get('VIEW_RENDERED')();
    },
  };
}

test('shares the actual Markdown selection and scopes with Notes Agent and Notes Scripts', async () => {
  const app = await fixture();
  const snapshot = (await app.plugin.getActiveDocument()).document;
  assert.equal(snapshot.text, 'Hello, note');
  assert.equal(snapshot.selection, 'Hello');
  assert.equal(snapshot.selectionSource, 'source');
  assert.equal(snapshot.canEditDocument, true);
  assert.deepEqual(snapshot.cursor, { line: 1, column: 6 });

  const cursor = await app.plugin.getSelection('agent', { scope: 'cursor' });
  assert.equal(cursor.selectionRevision, snapshot.cursorRevision);
  assert.deepEqual(cursor.position, { line: 1, column: 6, before: 'Hello', after: ', note' });

  const full = await app.plugin.getSelection('agent', { scope: 'document' });
  assert.equal(full.documentID, snapshot.id);
  assert.equal(full.text, snapshot.text);
  assert.equal(full.selectionRevision, snapshot.documentRevision);

  const script = await app.plugin.getSelection('scripts');
  assert.equal(script.scope, 'script');
  await app.plugin.replaceSelection('scripts', { token: script.token, text: '**Hi**\nWorld' });
  assert.equal(app.text, '**Hi**\r\nWorld, note');
  assert.equal(app.undoStops, 2);
  assert.equal(app.focused, 1);
  await assert.rejects(app.plugin.replaceSelection('scripts', { token: script.token, text: 'replayed' }), /重新获取/);
});

test('rejects wrong-owner, stale selection and stale disk writes', async () => {
  const app = await fixture();
  const original = await app.plugin.getSelection('agent', { scope: 'selection' });
  await assert.rejects(app.plugin.replaceSelection('scripts', { token: original.token, text: 'Other' }), /重新获取/);
  app.select(2, 7);
  await assert.rejects(app.plugin.replaceSelection('agent', { token: original.token, text: 'Changed' }), /正文、选区或光标已变化/);

  const later = await app.plugin.getSelection('agent', { scope: 'selection' });
  app.changeDiskHash('external');
  await assert.rejects(app.plugin.replaceSelection('agent', { token: later.token, text: 'Changed' }), /磁盘上的笔记已变化/);
  assert.equal(app.text, 'Hello, note');
  app.doc.writeable = false;
  assert.equal((await app.plugin.getActiveDocument()).document.canEditDocument, false);
  await assert.rejects(app.plugin.getSelection('agent', { scope: 'document' }), /只读/);
});

test('invalidates a plugin capture while checking its target on disk', async () => {
  const app = await fixture();
  const ready = Promise.withResolvers();
  app.deferDisk(() => ready.promise);
  const { token } = await app.plugin.getSelection('agent', { scope: 'document' });
  const pending = app.plugin.replaceSelection('agent', { token, text: 'Changed' });
  app.plugin.invalidate('agent');
  ready.resolve({ writeable: true, hash: 'disk' });
  await assert.rejects(pending, /编辑目标已变化/);
  assert.equal(app.text, 'Hello, note');
  app.changeActive(null);
  assert.deepEqual(await app.plugin.getActiveDocument(), { document: null });
});

test('maps uniquely positioned preview text and makes ambiguous previews read-only', async () => {
  const app = await fixture('# Heading');
  app.preview('Heading', 0, 7);
  const snapshot = (await app.plugin.getActiveDocument()).document;
  assert.equal(snapshot.selection, 'Heading');
  assert.equal(snapshot.selectionSource, 'preview');
  assert.equal(snapshot.editableSelection, true);
  const selection = await app.plugin.getSelection('agent', { scope: 'selection' });
  assert.equal(selection.selectionRevision, snapshot.selectionRevision);
  await app.plugin.replaceSelection('agent', { token: selection.token, text: 'Updated' });
  assert.equal(app.text, '# Updated');

  const ambiguous = await fixture('sample **sample**');
  ambiguous.preview('sample', 0, 6);
  const unmapped = (await ambiguous.plugin.getActiveDocument()).document;
  assert.equal(unmapped.selection, 'sample');
  assert.equal(unmapped.previewUnmapped, true);
  assert.equal(unmapped.editableSelection, false);
  await assert.rejects(ambiguous.plugin.getSelection('agent', { scope: 'selection' }), /可定位/);
  await assert.rejects(ambiguous.plugin.getSelection('scripts'), /请切换到源码或编辑模式/);
});
