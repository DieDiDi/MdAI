const { createHash, randomUUID } = require('node:crypto');
const { basename } = require('node:path');

const changed = '编辑目标已变化，请重新选择目标内容。';
const windows = process.platform === 'win32';

function createPluginEditor({ editorCommand, getActiveNote, focusEditor = () => {} }) {
  const captures = new Map();
  let epoch = 0;

  const run = (method, note, ...args) => editorCommand((method, path, windows, ...args) => {
    return window.__mdaiPluginEditor[method](path, windows, ...args);
  }, method, note.path, windows, ...args);

  const documentId = note => createHash('sha256').update(note.path, 'utf8').digest('hex');

  function activeNote() {
    const note = getActiveNote();
    if (!note) throw new Error('请先打开一篇 Markdown 笔记。');
    return note;
  }

  function stillActive(note, generation) {
    const current = getActiveNote();
    return generation === epoch && current?.id === note.id && current.path === note.path;
  }

  function assertCapture(owner, capture) {
    if (captures.get(owner) !== capture || !stillActive(capture.note, capture.epoch)) throw new Error(changed);
  }

  return {
    install: () => editorCommand(installPluginEditor),

    invalidate(owner) {
      if (owner === undefined) {
        epoch++;
        captures.clear();
      } else captures.delete(owner);
    },

    async getActiveDocument() {
      const note = getActiveNote();
      const generation = epoch;
      const snapshot = note && await run('snapshot', note);
      if (!snapshot || !stillActive(note, generation)) return { document: null };
      return { document: { ...snapshot, id: documentId(note), title: note.name ?? basename(note.path) } };
    },

    async getSelection(owner, params = {}) {
      const { scope: requested, requireNonempty } = params;
      if (requested !== undefined && !['selection', 'cursor', 'document'].includes(requested)) {
        throw new Error('插件请求的编辑范围无效。');
      }
      const scope = requested ?? (requireNonempty === true ? 'selection' : 'script');
      const note = activeNote();
      const capture = { note, scope, epoch, token: randomUUID() };
      captures.set(owner, capture);
      try {
        const selection = await run('capture', note, scope);
        assertCapture(owner, capture);
        capture.selection = selection;
        const { text, revision, position } = selection;
        return { text, token: capture.token, documentID: documentId(note), selectionRevision: revision,
          scope, ...(position ? { position } : {}) };
      } finally {
        if (!capture.selection && captures.get(owner) === capture) captures.delete(owner);
      }
    },

    async replaceSelection(owner, params = {}) {
      const { token, text } = params;
      if (typeof token !== 'string' || typeof text !== 'string') throw new Error('插件需要提供选区令牌和替换文本。');
      const capture = captures.get(owner);
      if (!capture?.selection || capture.token !== token) throw new Error('请重新获取当前选区。');
      assertCapture(owner, capture);
      capture.token = undefined;
      try {
        const diskHash = await run('diskHash', capture.note);
        assertCapture(owner, capture);
        const result = await run('replace', capture.note, capture.scope, capture.selection, text, diskHash);
        if (result.applied && capture.scope === 'script' && captures.get(owner) === capture && stillActive(capture.note, capture.epoch)) {
          // Restore focus for the next format command, without changing where the editor applied the edit.
          try {
            focusEditor();
            await run('focus', capture.note, capture.selection.modelId);
          } catch { /* The window may close after a successful edit. */ }
        }
        return result;
      } finally {
        if (captures.get(owner) === capture) captures.delete(owner);
      }
    },
  };
}

// This function is serialized into Yank Note. All editor/model checks run in that renderer.
// Preview mapping and scope semantics follow NotesContentController+PluginContext.swift.
function installPluginEditor() {
  if (window.__mdaiPluginEditor) return true;
  const ctx = window.ctx;
  const limit = 160_000;
  const invalid = '编辑目标已变化，请重新选择目标内容。';
  const inlineTags = new Set(['STRONG', 'EM', 'S', 'DEL', 'MARK', 'SUB', 'SUP', 'CODE', 'A']);
  let notification;
  let frameDocument;
  let rendered;
  let remembered;
  let sourceModel;
  let detachFrame;
  let observedEditor;
  let editorListeners = [];

  function notify() {
    if (notification !== undefined) return;
    notification = setTimeout(() => {
      notification = undefined;
      window.mdaiEditorHost?.notifyPluginContext?.();
    }, 35);
  }

  function attachEditor(editor) {
    if (!editor || editor === observedEditor) return;
    for (const listener of editorListeners) listener.dispose();
    observedEditor = editor;
    remembered = undefined;
    sourceModel = undefined;
    const focusSource = () => {
      remembered = undefined;
      sourceModel = editor.getModel();
      notify();
    };
    editorListeners = [
      editor.onDidFocusEditorText(focusSource),
      editor.onDidChangeCursorSelection(() => editor.hasTextFocus() ? focusSource() : notify()),
      editor.onDidChangeModel(() => {
        remembered = undefined;
        sourceModel = undefined;
        notify();
      }),
      editor.onDidChangeModelContent(notify),
    ];
  }

  function active(path, windows) {
    const normalize = value => {
      const normalized = String(value ?? '').replaceAll('\\', '/');
      return windows ? normalized.toLowerCase() : normalized;
    };
    const state = ctx.store.state;
    const doc = state.currentFile;
    if (!doc?.status || normalize(doc.absolutePath) !== normalize(path) ||
        !ctx.doc.isMarkdownFile(doc) || !ctx.editor.isDefault()) return null;
    const editor = ctx.editor.getEditor();
    const model = editor?.getModel();
    if (!model || model.isDisposed() || model.uri.toString() !== ctx.doc.toUri(doc)) return null;
    attachEditor(editor);
    const monaco = ctx.editor.getMonaco();
    const writable = !ctx.args.FLAG_READONLY && doc.writeable !== false &&
      !editor.getOption(monaco.editor.EditorOption.readOnly);
    return { state, doc, editor, model, monaco, writable };
  }

  function insidePreview(root, range) {
    return !!range && root.contains(range.startContainer) && root.contains(range.endContainer);
  }

  function readPreviewSelection(root) {
    const owner = root.ownerDocument;
    const tree = root.getRootNode();
    const read = selection => {
      if (!selection?.rangeCount) return null;
      let range = selection.getRangeAt(0);
      if (!insidePreview(root, range)) {
        const composed = selection.getComposedRanges?.({ shadowRoots: tree === owner ? [] : [tree] })?.[0];
        if (!insidePreview(root, composed)) return null;
        range = owner.createRange();
        range.setStart(composed.startContainer, composed.startOffset);
        range.setEnd(composed.endContainer, composed.endOffset);
      }
      if (range.collapsed) return null;
      const text = selection.toString() || range.toString();
      return text ? { range, text } : null;
    };
    return read(owner.getSelection()) ?? (tree === owner ? null : read(tree.getSelection?.()));
  }

  function remember(root, env, model, selection) {
    const { startContainer, startOffset, endContainer, endOffset } = selection.range;
    remembered = { root, env, model, version: model.getVersionId(), text: selection.text,
      domText: selection.range.toString(), bounds: { startContainer, startOffset, endContainer, endOffset } };
    sourceModel = undefined;
  }

  function attachFrame(owner) {
    if (!owner || owner === frameDocument) return;
    detachFrame?.();
    frameDocument = owner;
    rendered = ctx.view.getRenderEnv();
    remembered = undefined;
    let timer;

    function capture(clear) {
      const root = ctx.view.getViewDom();
      const env = ctx.view.getRenderEnv();
      const model = ctx.editor.getEditor()?.getModel();
      if (root?.ownerDocument !== owner || !env?.file || !model || ctx.doc.toUri(env.file) !== model.uri.toString()) return;
      const selection = readPreviewSelection(root);
      if (selection) remember(root, env, model, selection);
      else if (clear) remembered = undefined;
      else return;
      notify();
    }

    function changed() {
      clearTimeout(timer);
      timer = setTimeout(() => { if (owner.hasFocus()) capture(false); }, 35);
    }

    function interacted(event) {
      const root = ctx.view.getViewDom();
      if (!root || (!root.contains(event.target) && !event.composedPath().includes(root))) return;
      clearTimeout(timer);
      capture(true);
    }

    owner.addEventListener('selectionchange', changed);
    owner.addEventListener('pointerup', interacted, true);
    owner.addEventListener('keyup', interacted, true);
    detachFrame = () => {
      clearTimeout(timer);
      owner.removeEventListener('selectionchange', changed);
      owner.removeEventListener('pointerup', interacted, true);
      owner.removeEventListener('keyup', interacted, true);
    };
  }

  function selectedPreview(root, env, model) {
    attachFrame(root.ownerDocument);
    const focused = root.ownerDocument.defaultView?.frameElement === document.activeElement;
    const selected = readPreviewSelection(root);
    if (focused && selected) {
      remember(root, env, model, selected);
      return { ...selected, preferred: true };
    }
    if (focused && root.ownerDocument.hasFocus()) return null;
    if (remembered?.root === root && remembered.env === env && remembered.model === model &&
        remembered.version === model.getVersionId() && insidePreview(root, remembered.bounds)) {
      const { startContainer, startOffset, endContainer, endOffset } = remembered.bounds;
      const length = node => node.nodeType === 3 ? node.data.length : node.childNodes.length;
      if (startOffset <= length(startContainer) && endOffset <= length(endContainer)) {
        const range = root.ownerDocument.createRange();
        range.setStart(startContainer, startOffset);
        range.setEnd(endContainer, endOffset);
        if (!range.collapsed && range.toString() === remembered.domText) {
          return { range, text: remembered.text, preferred: true };
        }
      }
    }
    if (ctx.store.state.showEditor && sourceModel === model) return null;
    return selected && { ...selected, preferred: false };
  }

  function previewBlock(node, root, lineAttributes) {
    if (node.nodeType !== 3) return null;
    const block = node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,pre');
    return block && root.contains(block) && block.matches(lineAttributes) ? block : null;
  }

  function previewInlineWrappers(node, block) {
    const wrappers = [];
    for (let parent = node.parentElement; parent && parent !== block; parent = parent.parentElement) {
      if (parent.tagName === 'SPAN' && block.tagName === 'PRE') continue;
      if (!inlineTags.has(parent.tagName)) return null;
      wrappers.push(parent);
    }
    return wrappers;
  }

  // Reject ambiguous offsets and DOM text that has no matching literal Markdown range.
  function mapPreviewBoundary(block, node, offset, range, firstAttr, lastAttr, { model, monaco }) {
    const first = Number(block.getAttribute(firstAttr));
    const last = Number(block.getAttribute(lastAttr)) - 1;
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first ||
        last > model.getLineCount()) return null;
    const start = model.getOffsetAt({ lineNumber: first, column: 1 });
    const original = model.getValueInRange(new monaco.Range(first, 1, last, model.getLineMaxColumn(last)));
    if (original.length > 100_000) return null;
    const source = original.replace(/\r\n/g, '\n');
    const walk = block.ownerDocument.createTreeWalker(block, 4);
    const runs = [];
    let target = -1;
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (!text.data) continue;
      if (!previewInlineWrappers(text, block) && range.intersectsNode(text)) return null;
      if (text === node) target = runs.length;
      runs.push(text.data);
    }
    if (target < 0 || offset > node.data.length) return null;
    let earliest = 0;
    let latest = source.length;
    for (let i = 0; i <= target; i++) {
      const match = source.indexOf(runs[i], earliest);
      if (match < 0) return null;
      earliest = match + (i === target ? 0 : runs[i].length);
    }
    for (let i = runs.length - 1; i >= target; i--) {
      const match = source.lastIndexOf(runs[i], latest - runs[i].length);
      if (match < 0 || match + runs[i].length > latest) return null;
      latest = match;
    }
    if (earliest !== latest) return null;
    const normalized = earliest + offset;
    const crCount = original.includes('\r\n') ? source.slice(0, normalized).split('\n').length - 1 : 0;
    return start + normalized + crCount;
  }

  function mapPreviewRange(range, root, env, info) {
    const { model, monaco } = info;
    if (model.getValue().replace(/\r\n/g, '\n') !== env.source) return null;
    const { SOURCE_LINE_START: firstAttr, SOURCE_LINE_END: lastAttr } = ctx.args.DOM_ATTR_NAME;
    const attrs = `[${firstAttr}][${lastAttr}]`;
    const firstBlock = previewBlock(range.startContainer, root, attrs);
    const lastBlock = previewBlock(range.endContainer, root, attrs);
    if (!firstBlock || !lastBlock) return null;
    const firstWrappers = previewInlineWrappers(range.startContainer, firstBlock);
    const lastWrappers = previewInlineWrappers(range.endContainer, lastBlock);
    if (!firstWrappers || !lastWrappers || firstWrappers.length !== lastWrappers.length ||
        firstWrappers.some((element, i) => element !== lastWrappers[i])) return null;
    const start = mapPreviewBoundary(firstBlock, range.startContainer, range.startOffset, range, firstAttr, lastAttr, info);
    const end = mapPreviewBoundary(lastBlock, range.endContainer, range.endOffset, range, firstAttr, lastAttr, info);
    if (start === null || end === null || end <= start) return null;
    const from = model.getPositionAt(start);
    const to = model.getPositionAt(end);
    return new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
  }

  function currentSelection(info) {
    const { state, model, editor } = info;
    let preview;
    if (state.showView) {
      const root = ctx.view.getViewDom();
      const env = ctx.view.getRenderEnv();
      if (root && env?.file && ctx.doc.toUri(env.file) === model.uri.toString()) {
        const selected = selectedPreview(root, env, model);
        if (selected) preview = { ...selected, kind: 'preview',
          range: rendered === env ? mapPreviewRange(selected.range, root, env, info) : null };
      }
    }
    if (preview && (preview.preferred || !state.showEditor)) return preview;
    const ranges = state.showEditor ? editor.getSelections() : null;
    const range = ranges?.length === 1 && !ranges[0].isEmpty() ? ranges[0] : null;
    if (range) return { kind: 'source', text: model.getValueInRange(range), range };
    return editor.hasTextFocus() ? null : preview;
  }

  function editRange(info, scope, selection) {
    const { state, model, editor, monaco } = info;
    if (scope === 'document') return { kind: 'document', range: model.getFullModelRange() };
    if (scope === 'script') {
      const ranges = editor.getSelections();
      return ranges?.length === 1 ? { kind: 'source', range: ranges[0] } : null;
    }
    if (scope === 'selection') return selection;
    const inPreview = selection?.kind === 'preview';
    const position = inPreview ? selection.range?.getEndPosition() :
      state.showEditor && editor.getSelections()?.length === 1 ? editor.getPosition() : null;
    if (!position) return null;
    const { lineNumber, column } = position;
    return { kind: inPreview ? 'preview-cursor' : 'source-cursor',
      range: new monaco.Range(lineNumber, column, lineNumber, column) };
  }

  function offsets(model, range) {
    return [model.getOffsetAt(range.getStartPosition()), model.getOffsetAt(range.getEndPosition())];
  }

  function revision(model, { kind, range }) {
    return [model.id, model.getVersionId(), kind, ...offsets(model, range)].join(':');
  }

  function snapshot(path, windows) {
    const info = active(path, windows);
    if (!info) return null;
    const { model, writable, state } = info;
    const content = model.getValue();
    const selection = currentSelection(info);
    const range = selection?.range;
    const canWrite = writable && !state.inComposition;
    const whole = canWrite && content.length <= limit ? editRange(info, 'document') : null;
    const cursor = canWrite ? editRange(info, 'cursor', selection) : null;
    const position = cursor?.range.getStartPosition();
    const [start, end] = range ? offsets(model, range) : [];
    return {
      text: content.length > limit ? content.slice(0, limit) + '\n[正文在这里截断]' : content,
      canEditDocument: !!whole,
      ...(whole ? { documentRevision: revision(model, whole) } : {}),
      canEditCursor: !!cursor,
      ...(cursor ? { cursorRevision: revision(model, cursor), cursor: { line: position.lineNumber, column: position.column } } : {}),
      ...(selection ? { selection: selection.text.slice(0, limit), selectionSource: selection.kind,
        previewUnmapped: selection.kind === 'preview' && !range,
        editableSelection: !!range && selection.text.length <= limit && end - start <= limit && canWrite,
        selectionRevision: range ? revision(model, selection) : null } : {}),
    };
  }

  function captureRange(path, windows, scope) {
    const info = active(path, windows);
    if (!info) throw new Error('当前文档无法通过插件修改。');
    const { model, state, writable } = info;
    if (scope === 'script' && !state.showEditor) throw new Error('请切换到源码或编辑模式，再使用格式脚本。');
    if (!writable) throw new Error('当前笔记为只读。');
    if (state.inComposition) throw new Error('请先完成输入法组字。');
    const selected = scope === 'cursor' || scope === 'selection' ? currentSelection(info) : undefined;
    const selection = editRange(info, scope, selected);
    const range = selection?.range;
    if (!range) {
      const errors = { cursor: '请在源码中放置光标，或选中一段可定位的预览文字。',
        selection: '请选中一段可定位的正文。复杂预览选区可在源码中重新选择。',
        script: '请在源码中放置一个光标或选择一段文字。' };
      throw new Error(errors[scope] ?? '无法定位当前正文。');
    }
    const [start, end] = offsets(model, range);
    if (scope !== 'script' && end - start > limit) throw new Error('编辑范围过长，请缩小后重试。');
    return { info, selection, range, start, end };
  }

  function capture(path, windows, scope) {
    const { info: { model }, selection, range, start } = captureRange(path, windows, scope);
    let position;
    if (scope === 'cursor') {
      const { lineNumber: line, column } = range.getStartPosition();
      const content = model.getValue();
      position = { line, column, before: content.slice(Math.max(0, start - 500), start), after: content.slice(start, start + 500) };
    }
    return { modelId: model.id, revision: revision(model, selection),
      text: model.getValueInRange(range), ...(position ? { position } : {}) };
  }

  async function diskHash(path, windows) {
    const info = active(path, windows);
    if (!info) throw new Error(invalid);
    let disk;
    try { disk = await ctx.api.readFile({ repo: info.doc.repo, path: info.doc.path }); }
    catch { throw new Error('无法核对磁盘上的笔记，请确认文件仍然存在。'); }
    if (disk?.writeable !== true || typeof disk.hash !== 'string' || !disk.hash) throw new Error('磁盘上的笔记无法写入。');
    return disk.hash;
  }

  function replace(path, windows, scope, captured, replacement, hash) {
    const { info: { doc, editor, model, monaco }, selection, range, start, end } = captureRange(path, windows, scope);
    if (hash !== doc.contentHash) throw new Error('磁盘上的笔记已变化，请重新载入笔记。');
    if (revision(model, selection) !== captured.revision || model.getValueInRange(range) !== captured.text) {
      throw new Error('正文、选区或光标已变化，请重新选择编辑范围。');
    }
    const text = replacement.replace(/\r\n|\r|\n/g, model.getEOL());
    if (text === captured.text) return { applied: true };
    editor.pushUndoStop();
    const applied = editor.executeEdits('pmaster-notes-plugin', [{ range, text }], () => {
      const first = model.getPositionAt(start === end || scope === 'document' ? start + text.length : start);
      const last = model.getPositionAt(start + text.length);
      return [new monaco.Selection(first.lineNumber, first.column, last.lineNumber, last.column)];
    });
    editor.pushUndoStop();
    if (!applied) throw new Error('无法应用这次修改。');
    return { applied: true };
  }

  attachEditor(ctx.editor.getEditor());
  ctx.registerHook('DOC_SWITCHED', () => {
    attachEditor(ctx.editor.getEditor());
    notify();
  });
  ctx.registerHook('VIEW_RENDERED', () => {
    rendered = ctx.view.getRenderEnv();
    notify();
  });
  ctx.registerHook('VIEW_RENDER_IFRAME_READY', ({ iframe }) => attachFrame(iframe.contentDocument));
  void ctx.view.getRenderIframe().then(iframe => attachFrame(iframe.contentDocument)).catch(() => {});

  window.__mdaiPluginEditor = Object.freeze({ snapshot, capture, diskHash, replace,
    focus(path, windows, modelId) {
      const info = active(path, windows);
      if (info?.model.id === modelId) info.editor.focus();
    } });
  return true;
}

module.exports = { createPluginEditor };
