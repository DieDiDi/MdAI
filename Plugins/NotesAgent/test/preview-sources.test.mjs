import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

test('PMaster preview changes refresh the attached text and edits use the matching Markdown range', async () => {
  const window = new EventTarget();
  window.parent = window;
  window.setInterval = () => 1;
  window.clearInterval = () => {};
  const document = new EventTarget();
  document.visibilityState = 'visible';
  globalThis.window = window;
  globalThis.document = document;

  let note = { id: 'fixture', title: 'Demo.md', text: 'An **example** and a reference.' };
  let currentRevision;
  let replacement;
  window.webkit = { messageHandlers: { notesPlugin: {
    async postMessage({ method, params }) {
      if (method === 'getActiveDocument') return { document: note };
      if (method === 'getSelection') {
        return { scope: params.scope, documentID: note.id, token: 'bound-token',
          text: 'An **example**', selectionRevision: currentRevision };
      }
      assert.equal(method, 'replaceSelection');
      replacement = params;
      return { applied: true };
    },
  } } };

  const { createSources } = await import('../web/sources.ts');
  const sources = createSources(() => ({ followFocus: true, attachSelection: true }));
  try {
    sources.connect();
    await setImmediate();
    const refresh = async (patch) => {
      note = { ...note, ...patch };
      window.dispatchEvent(new Event('pmaster-note-context-change'));
      await setImmediate();
      return sources.editorContext().selection;
    };
    const unmapped = await refresh({
      selection: 'An example', selectionSource: 'preview', editableSelection: false, previewUnmapped: true,
    });
    assert.equal(unmapped?.text, 'An example');
    assert.equal(unmapped.previewUnmapped, true);
    await assert.rejects(sources.captureEditorEdit('selection', [unmapped]));

    const mapped = await refresh({
      editableSelection: true, previewUnmapped: false, selectionRevision: 'revision-1',
    });
    currentRevision = 'new-range-with-same-text';
    await assert.rejects(sources.captureEditorEdit('selection', [mapped]));
    currentRevision = 'revision-1';
    const target = await sources.captureEditorEdit('selection', [mapped]);
    assert.equal(target.text, 'An **example**');
    await target.replace('An **updated example**');
    assert.deepEqual(replacement, { token: 'bound-token', text: 'An **updated example**' });
    assert.equal(await refresh({ selection: undefined }), undefined);
  } finally {
    sources.dispose();
    delete globalThis.window;
    delete globalThis.document;
  }
});
