import { checkDiskSynchronously, randomUUID } from './editor-platform.mjs'

export class EditorError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const fail = (code, message) => { throw new EditorError(code, message) }

export function activeDocument(ctx) {
  const doc = ctx.store.state.currentFile
  if (!doc?.status || !ctx.doc.isMarkdownFile(doc) || !ctx.editor.isDefault()) return null
  const editor = ctx.editor.getEditor()
  const model = editor?.getModel()
  const uri = ctx.doc.toUri(doc)
  if (!model || model.uri.toString() !== uri) return null
  return { doc, editor, model, uri }
}

function checkEditorWritable(ctx, active) {
  const { doc, editor } = active
  if (ctx.args.FLAG_READONLY || doc.writeable === false ||
      editor.getOption(ctx.editor.getMonaco().editor.EditorOption.readOnly)) {
    fail('read_only', '目标笔记当前为只读。')
  }
}

export function captureTask(ctx, requestedScope, omitSelection = false, previewSelection = null) {
  const active = activeDocument(ctx)
  if (!active) fail('no_document', '请先在默认编辑器打开一篇 Markdown 笔记。')
  const { doc, model, editor, uri } = active
  const selection = editor.getSelection()
  const position = editor.getPosition()
  if (!selection || !position) fail('no_selection', '请先在编辑器中放置光标。')
  const text = model.getValue()
  const revision = model.getVersionId()
  const preview = !omitSelection && previewSelection?.uri === uri ? previewSelection : null
  const mapped = preview?.revision === revision ? preview.range : null
  const cursor = mapped?.end ?? model.getOffsetAt(position)
  const start = preview ? mapped?.start ?? cursor : model.getOffsetAt(selection.getStartPosition())
  const end = preview ? mapped?.end ?? cursor : model.getOffsetAt(selection.getEndPosition())
  const scope = preview && !mapped ? 'read' : requestedScope === 'auto' ?
    (start === end || omitSelection ? 'document' : 'selection') : requestedScope
  if (scope === 'selection' && start === end) fail('empty_selection', '请先选中要引用的文字。')
  const reference = preview ? { start: mapped?.start ?? null, end: mapped?.end ?? null, renderedText: preview.text } :
    omitSelection ? { start: cursor, end: cursor } : { start, end }
  return {
    id: randomUUID(), doc: { ...doc }, model, uri, text, cursor, scope,
    selection: reference,
    start: scope === 'document' || scope === 'read' ? 0 : scope === 'cursor' ? cursor : start,
    end: scope === 'document' || scope === 'read' ? text.length : scope === 'cursor' ? cursor : end,
    revision,
    wasTabbed: hasTab(ctx, uri), abort: new AbortController(), operations: new Map(),
  }
}

function hasTab(ctx, uri) {
  return ctx.store.state.tabs.some(tab => ctx.doc.toUri(tab.payload?.file) === uri)
}

function binding(ctx, task) {
  if (task.abort.signal.aborted) fail('cancelled', '本轮已停止。')
  if (task.invalid) fail(task.invalid.code, task.invalid.message)
  if (task.wasTabbed && !hasTab(ctx, task.uri)) fail('closed', '目标笔记的标签页已关闭。')
  if (task.model.isDisposed()) fail('unavailable', '编辑模型已卸载。请重新打开目标笔记后再次发送。')
  if (task.model.getVersionId() !== task.revision) fail('conflict', '正文版本已变化。请基于最新内容重新发送。')
}

export function assertTask(ctx, task) {
  return binding(ctx, task)
}

export function describeTask(ctx, task) {
  binding(ctx, task)
  const { start, end, model, text, doc, cursor, scope, revision, uri, selection } = task
  const selectedText = selection.start === null ? selection.renderedText : text.slice(selection.start, selection.end)
  return {
    taskId: task.id, document: { name: doc.name, path: doc.path, uri }, scope, revision,
    cursor: selection.start === null ? null : { offset: cursor, ...model.getPositionAt(cursor) },
    selection: { start: selection.start, end: selection.end, text: selectedText.slice(0, 4000),
      ...(selection.renderedText === undefined ? {} : { renderedText: selection.renderedText.slice(0, 4000) }) },
    writableRange: scope === 'read' ? null : { start, end },
    excerpt: selection.start === null ? selectedText.slice(0, 580) :
      text.slice(Math.max(0, cursor - 220), Math.min(text.length, cursor + 360)),
    offsetEncoding: 'UTF-16', lineCount: model.getLineCount(), textLength: text.length,
  }
}

export function readDocument(ctx, task, { startLine = 1, endLine = startLine + 119 } = {}) {
  binding(ctx, task)
  const { model, text } = task
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 ||
      endLine < startLine || startLine > model.getLineCount()) {
    fail('invalid_lines', '行号从 1 开始，且必须落在文档范围内。')
  }
  const lastLine = Math.min(endLine, model.getLineCount())
  const offset = model.getOffsetAt({ lineNumber: startLine, column: 1 })
  const end = model.getOffsetAt({ lineNumber: lastLine, column: model.getLineMaxColumn(lastLine) })
  if (end - offset > 180_000) fail('too_long', '该行范围太长，请读取较少的行。')
  return { revision: task.revision, startLine, endLine: lastLine, offset, text: text.slice(offset, end) }
}

function isTextBoundary(text, offset) {
  const prev = text.charCodeAt(offset - 1)
  const next = text.charCodeAt(offset)
  return !(prev === 13 && next === 10) && !(prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff)
}

function prepare(task, edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 200) {
    fail('invalid_edits', '每次提交需要 1 至 200 处修改。')
  }
  if (!edits.every(edit => edit && typeof edit === 'object')) fail('invalid_edits', '修改项必须是对象。')
  const sorted = edits.map(({ start, end, expected, text }) => ({ start, end, expected, text }))
    .sort((a, b) => a.start - b.start || a.end - b.end)
  let previous
  for (const edit of sorted) {
    const { start, end, expected, text } = edit
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < task.start || end > task.end || end < start) {
      fail('out_of_scope', '修改范围超出了发送时授权的范围。')
    }
    if (!isTextBoundary(task.text, start) || !isTextBoundary(task.text, end)) {
      fail('invalid_boundary', '修改位置拆开了 emoji 或 CRLF 换行。')
    }
    if (previous && (start < previous.end || start === previous.start)) fail('overlap', '修改范围相交。')
    if (typeof text !== 'string' || typeof expected !== 'string') fail('invalid_edits', '请输入原文与替换文本。')
    if (task.text.slice(start, end) !== expected) fail('original_mismatch', '所提供的原文与目标范围不一致。')
    // Monaco normalizes inserted newlines to the current model's EOL.
    edit.text = text.replace(/\r\n|\r|\n/g, task.model.getEOL())
    previous = edit
  }
  return sorted.filter(edit => edit.expected !== edit.text)
}

function identifyOperation(operations, { operationId, revision, edits }) {
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 100) {
    fail('invalid_operation', '需要有效的操作标识。')
  }
  const fingerprint = JSON.stringify([revision, Array.isArray(edits) ?
    edits.map(edit => edit && [edit.start, edit.end, edit.expected, edit.text]) : edits])
  const prior = operations.get(operationId)
  if (prior && fingerprint !== prior.fingerprint) fail('id_reused', '同一个操作标识已用于另一项修改。')
  return { operationId, fingerprint, prior: prior?.result }
}

export function replayEdits(operations, params) {
  return identifyOperation(operations, params).prior
}

function authorizeCommit(ctx, task, revision) {
  binding(ctx, task)
  if (task.scope === 'read') fail('read_only', '本轮仅问答。')
  if (revision !== task.revision) fail('conflict', '提交使用了过期的正文版本。')
  const active = activeDocument(ctx)
  if (active?.uri !== task.uri || active.model !== task.model) {
    fail('return_to_target', '请返回目标标签页后继续。')
  }
  if (ctx.store.state.inComposition) fail('composing', '请先完成输入法组字，再发起编辑。')
  checkEditorWritable(ctx, active)
  return active
}

export function applyEdits(ctx, task, params) {
  const operation = identifyOperation(task.operations, params)
  if (operation.prior) return { result: operation.prior, replay: true }
  const active = authorizeCommit(ctx, task, params.revision)
  checkDiskSynchronously(active.doc, fail)
  return commitEdits(task, params.edits, operation, active)
}

export async function applyEditsWithDiskValidation(ctx, task, params) {
  const initialOperation = identifyOperation(task.operations, params)
  if (initialOperation.prior) return { result: initialOperation.prior, replay: true }
  const initial = authorizeCommit(ctx, task, params.revision)
  const absolutePath = initial.doc.absolutePath
  const file = { repo: initial.doc.repo, path: initial.doc.path }
  // The existing Yank Note file API checks the on-disk hash and write permission.
  // Editing still targets the unsaved Monaco model, never the returned disk text.
  let disk
  try {
    disk = await ctx.api.readFile(file)
  } catch {
    const exists = await ctx.api.existsFile(file).catch(() => undefined)
    if (exists === false) fail('deleted', '目标笔记已删除或移动。')
    fail('disk_check_failed', '无法核对磁盘上的笔记，请重新载入后再试。')
  }
  const operation = identifyOperation(task.operations, params)
  if (operation.prior) return { result: operation.prior, replay: true }
  const active = authorizeCommit(ctx, task, params.revision)
  if (active.doc.absolutePath !== absolutePath || typeof disk?.hash !== 'string' ||
      disk.hash !== active.doc.contentHash) {
    fail('conflict', '磁盘内容已变化。请在 Yank Note 重新载入笔记后发起请求。')
  }
  if (disk.writeable !== true) fail('read_only', '目标笔记无法写入。')
  return commitEdits(task, params.edits, operation, active)
}

function commitEdits(task, edits, { operationId, fingerprint }, active) {
  const changes = prepare(task, edits)
  const { editor, model } = active
  let delta = 0
  let cursor = task.cursor
  const operations = changes.map(change => {
    const start = model.getPositionAt(change.start)
    const end = model.getPositionAt(change.end)
    change.line = start.lineNumber
    change.newStart = change.start + delta
    change.newEnd = change.newStart + change.text.length
    delta += change.text.length - change.expected.length
    if (task.cursor >= change.start) {
      cursor = task.cursor <= change.end ? change.newEnd : task.cursor + delta
    }
    return {
      range: { startLineNumber: start.lineNumber, startColumn: start.column,
        endLineNumber: end.lineNumber, endColumn: end.column },
      text: change.text,
    }
  })
  if (operations.length) {
    editor.pushUndoStop()
    if (!editor.executeEdits('codex-sidebar', operations)) fail('apply_failed', 'Monaco 未接受这次修改。')
    editor.pushUndoStop()
    task.text = model.getValue()
    task.revision = model.getVersionId()
    task.cursor = cursor
    task.end += delta
    task.selection = task.scope === 'selection' ? { start: task.start, end: task.end } :
      { start: cursor, end: cursor }
  }
  const result = { revision: task.revision, changes }
  task.operations.set(operationId, { fingerprint, result })
  return { result, replay: false }
}

export function locateChange(ctx, commit, change) {
  const active = activeDocument(ctx)
  if (active?.uri !== commit.uri || active.model !== commit.model.deref()) {
    fail('return_to_target', '请先返回这次修改对应的标签页。')
  }
  if (active.model.getVersionId() !== commit.revision) {
    fail('conflict', '正文已继续编辑，旧差异的坐标已失效。')
  }
  const start = active.model.getPositionAt(change.newStart)
  const end = active.model.getPositionAt(change.newEnd)
  const range = { startLineNumber: start.lineNumber, startColumn: start.column,
    endLineNumber: end.lineNumber, endColumn: end.column }
  active.editor.setSelection(range)
  active.editor.revealRangeInCenter(range)
  active.editor.focus()
}
