import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyEdits, applyEditsWithDiskValidation, captureTask, describeTask, readDocument } from '../src/editor.mjs'

function fixture(t, initialText = '上🙂\r\n重复\r\n重复') {
  const directory = mkdtempSync(join(tmpdir(), 'mdai-editor-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const absolutePath = join(directory, 'example.md')
  writeFileSync(absolutePath, initialText)
  const hash = createHash('md5').update(initialText).digest('hex')
  const doc = { type: 'file', path: '/example.md', absolutePath, name: 'example.md', status: 'loaded',
    contentHash: hash, writeable: true }
  let text = initialText
  let version = 1
  let undoStops = 0
  let active = true
  const lines = () => text.split('\r\n')
  const model = {
    uri: { toString: () => doc.path },
    getValue: () => text,
    getVersionId: () => version,
    getLineCount: () => lines().length,
    getLineMaxColumn: line => lines()[line - 1].length + 1,
    getOffsetAt: ({ lineNumber, column }) =>
      lines().slice(0, lineNumber - 1).reduce((offset, line) => offset + line.length + 2, 0) + column - 1,
    getPositionAt(offset) {
      const prefix = text.slice(0, offset).split('\r\n')
      return { lineNumber: prefix.length, column: prefix.at(-1).length + 1 }
    },
    getEOL: () => '\r\n',
    isDisposed: () => false,
  }
  const state = { currentFile: doc, tabs: [{ payload: { file: doc } }] }
  const editor = {
    getModel: () => active ? model : null,
    getPosition: () => model.getPositionAt(initialText.length),
    getSelection: () => ({
      getStartPosition: () => model.getPositionAt(initialText.lastIndexOf('重复')),
      getEndPosition: () => model.getPositionAt(initialText.length),
    }),
    getOption: () => false,
    pushUndoStop() { undoStops += 1 },
    executeEdits(_, operations) {
      const offsets = operations.map(({ range, text }) => ({
        start: model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }),
        end: model.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }), text,
      }))
      for (const edit of offsets.reverse()) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
      version += 1
      return true
    },
  }
  const ctx = {
    args: { FLAG_READONLY: false },
    doc: { isMarkdownFile: () => true, toUri: item => item?.path },
    store: { state },
    editor: { getEditor: () => editor, isDefault: () => true,
      getMonaco: () => ({ editor: { EditorOption: { readOnly: 1 } } }) },
  }
  return { ctx, state, absolutePath, getText: () => text, undoStops: () => undoStops,
    bump: () => { version += 1 }, switchAway: () => { active = false } }
}

const replacement = (task, text = '新的\n🙂') => ({
  operationId: 'operation-1', revision: task.revision,
  edits: [{ start: task.start, end: task.end, expected: task.text.slice(task.start, task.end), text }],
})

test('selected duplicate, CRLF normalization, UTF-16 offsets and replay', t => {
  const { ctx, getText, undoStops } = fixture(t)
  const task = captureTask(ctx, 'selection')
  assert.deepEqual(describeTask(ctx, task).selection, { start: 9, end: 11, text: '重复' })
  assert.deepEqual(readDocument(ctx, task, { startLine: 2 }), {
    revision: 1, startLine: 2, endLine: 3, offset: 5, text: '重复\r\n重复',
  })
  const params = replacement(task)
  const first = applyEdits(ctx, task, params)
  assert.equal(getText(), '上🙂\r\n重复\r\n新的\r\n🙂')
  assert.equal(first.result.changes[0].text, '新的\r\n🙂')
  assert.equal(undoStops(), 2)
  assert.deepEqual(applyEdits(ctx, task, params), { result: first.result, replay: true })
  assert.equal(undoStops(), 2)
  assert.throws(() => applyEdits(ctx, task, { ...params, revision: 2 }), { code: 'id_reused' })
})

test('a bad range prevents the whole batch', t => {
  const { ctx, getText, undoStops } = fixture(t)
  const task = captureTask(ctx, 'document')
  const params = { ...replacement(task), edits: [
    { start: 0, end: 1, expected: '上', text: '新' },
    { start: 2, end: 3, expected: task.text.slice(2, 3), text: '坏' },
  ] }
  assert.throws(() => applyEdits(ctx, task, params), { code: 'invalid_boundary' })
  assert.equal(getText(), task.text)
  assert.equal(undoStops(), 0)
})

test('scope, changes on disk, version change and closed target are checked', t => {
  const { ctx, state, absolutePath, bump } = fixture(t)
  const task = captureTask(ctx, 'selection')
  const commit = replacement(task)
  assert.throws(() => applyEdits(ctx, task, { ...commit, edits: [{
    start: 0, end: 1, expected: '上', text: '别处',
  }] }), { code: 'out_of_scope' })
  writeFileSync(absolutePath, 'changed externally')
  assert.throws(() => applyEdits(ctx, task, commit), { code: 'conflict' })
  bump()
  assert.throws(() => readDocument(ctx, task), { code: 'conflict' })
  state.tabs = []
  assert.throws(() => applyEdits(ctx, task, commit), { code: 'closed' })
})

test('read-only scope, cancellation and inactive model cannot write', t => {
  const { ctx, switchAway } = fixture(t)
  const task = captureTask(ctx, 'read')
  assert.throws(() => applyEdits(ctx, task, replacement(task)), { code: 'read_only' })
  const edit = captureTask(ctx, 'selection')
  switchAway()
  assert.throws(() => applyEdits(ctx, edit, replacement(edit)), { code: 'return_to_target' })
  edit.abort.abort()
  assert.throws(() => applyEdits(ctx, edit, replacement(edit)), { code: 'cancelled' })
})

test('preview selection takes precedence and stale offsets allow questions only', t => {
  const { ctx, state, bump } = fixture(t)
  const preview = { uri: state.currentFile.path, revision: 1, text: '重复', range: { start: 5, end: 7 } }
  const task = captureTask(ctx, 'auto', false, preview)
  const context = describeTask(ctx, task)
  assert.deepEqual(context.selection, { start: 5, end: 7, text: '重复', renderedText: '重复' })
  assert.deepEqual(context.writableRange, { start: 5, end: 7 })
  bump()
  const stale = captureTask(ctx, 'selection', false, preview)
  assert.equal(describeTask(ctx, stale).writableRange, null)
  assert.equal(describeTask(ctx, stale).selection.text, '重复')
  assert.throws(() => applyEdits(ctx, stale, replacement(stale)), { code: 'read_only' })
})

test('embedded editor rechecks the Monaco version after disk preflight', async t => {
  const { ctx, state, getText, bump, undoStops } = fixture(t)
  let verifyDisk
  ctx.api = { readFile: () => new Promise(resolve => { verifyDisk = resolve }) }
  const task = captureTask(ctx, 'selection')
  const edited = applyEditsWithDiskValidation(ctx, task, replacement(task))
  bump()
  verifyDisk({ hash: state.currentFile.contentHash, writeable: true })
  await assert.rejects(edited, { code: 'conflict' })
  assert.equal(getText(), task.text)
  assert.equal(undoStops(), 0)
})

test('embedded editor preserves disk checks and idempotent edits', async t => {
  const { ctx, state, getText, undoStops } = fixture(t)
  const task = captureTask(ctx, 'selection')
  const params = replacement(task)
  ctx.api = { readFile: async () => ({ hash: 'external change', writeable: true }) }
  await assert.rejects(applyEditsWithDiskValidation(ctx, task, params), { code: 'conflict' })
  ctx.api.readFile = async () => ({ hash: state.currentFile.contentHash, writeable: false })
  await assert.rejects(applyEditsWithDiskValidation(ctx, task, params), { code: 'read_only' })
  ctx.api.readFile = async () => ({ hash: state.currentFile.contentHash, writeable: true })
  const results = await Promise.all([
    applyEditsWithDiskValidation(ctx, task, params),
    applyEditsWithDiskValidation(ctx, task, params),
  ])
  assert.deepEqual(results.map(result => result.replay), [false, true])
  assert.deepEqual(results[0].result, results[1].result)
  assert.equal(undoStops(), 2)
  assert.equal(getText(), '上🙂\r\n重复\r\n新的\r\n🙂')
})
