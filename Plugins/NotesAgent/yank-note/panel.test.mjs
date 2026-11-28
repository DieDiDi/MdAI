import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

test("generated panel validates the context channel and follows note content without a remount", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "notes-agent-panel-"));
  try {
    mkdirSync(join(scratch, "web"));
    mkdirSync(join(scratch, "dist"));
    writeFileSync(join(scratch, "embed-token"), "a".repeat(64));
    writeFileSync(join(scratch, "web/index.html"),
      '<html><head><link rel="stylesheet" href="/styles.css"></head>' +
      '<body><script src="/bundle.js" defer></script></body></html>');
    writeFileSync(join(scratch, "web/styles.css"), "body { margin: 0; }");
    writeFileSync(join(scratch, "dist/bundle.js"), "window.childBundle = true;");
    const path = join(scratch, "plugin.js");
    execFileSync(process.execPath, [
      fileURLToPath(new URL("build.mjs", import.meta.url)),
      "--token-file", join(scratch, "embed-token"),
      "--html", join(scratch, "web/index.html"),
      "--out", path,
    ]);
    assert.equal(statSync(path).mode & 0o777, 0o600);

    const mount = [];
    const unmount = [];
    const listeners = new Map();
    const editorEvents = new Map();
    const previewEvents = new Map();
    const hooks = new Map();
    const timers = new Map();
    const actions = [];
    const panels = [];
    let loaded;
    let opened;
    let serial = 0;
    const runTimers = () => {
      for (const [id, run] of timers) {
        timers.delete(id);
        run();
      }
    };
    const window = {
      crypto: { randomUUID: () => `local-${++serial}` },
      location: { origin: "http://127.0.0.1:8974" },
      registerPlugin(plugin) { loaded = plugin; },
      addEventListener(name, callback) { listeners.set(name, callback); },
      removeEventListener(name) { listeners.delete(name); },
    };

    const original = { status: "loaded", path: "/A.md", name: "A.md" };
    const store = { state: { currentFile: original } };
    let version = 1;
    let content = "unsaved\nA";
    let selection = "";
    const model = {
      uri: "/A.md", isDisposed: () => false, getVersionId: () => version,
      getValue: () => content, getValueInRange: () => selection,
    };
    const editor = {
      getModel: () => model, getSelection: () => ({}), hasTextFocus: () => false,
    };
    for (const name of [
      "onDidChangeModel", "onDidChangeModelContent", "onDidChangeCursorSelection", "onDidFocusEditorText",
    ]) {
      editor[name] = callback => {
        editorEvents.set(name, callback);
        return { dispose: () => editorEvents.delete(name) };
      };
    }
    const previewNode = {};
    const preview = {
      hasFocus: () => true,
      getSelection: () => ({
        rangeCount: 1, anchorNode: previewNode, focusNode: previewNode,
        toString: () => "selected preview",
      }),
      addEventListener: (name, callback) => previewEvents.set(name, callback),
      removeEventListener: name => previewEvents.delete(name),
    };
    const frame = { contentWindow: {} };
    const ctx = {
      args: { MODE: "normal" },
      workbench: { ContentRightSide: {
        registerPanel: panel => panels.push(panel),
        show: name => { opened = name; },
      } },
      lib: { vue: {
        ref: () => ({ value: frame }),
        h: (tag, props) => ({ tag, props }),
        watch() {}, onActivated() {},
        onMounted: callback => mount.push(callback),
        onUnmounted: callback => unmount.push(callback),
      } },
      store,
      doc: { isMarkdownFile: file => file.path.endsWith(".md"), toUri: file => file.path },
      editor: { isDefault: () => true, getEditor: () => editor, whenEditorReady: async () => ({ editor }) },
      view: {
        getViewDom: () => ({ ownerDocument: preview, contains: node => node === previewNode }),
        getRenderEnv: () => ({ file: original }),
        getRenderIframe: async () => ({ contentDocument: preview }),
      },
      registerHook: (name, callback) => hooks.set(name, callback),
      removeHook: name => hooks.delete(name),
      action: { registerAction: action => actions.push(action) },
      statusBar: { tapMenus() {} },
    };
    runInNewContext(readFileSync(path, "utf8"), {
      window,
      setTimeout: callback => { timers.set(++serial, callback); return serial; },
      clearTimeout: id => timers.delete(id),
    });
    assert.equal(loaded.name, "notes-agent");
    loaded.register(ctx);
    assert.equal(panels[0].keepAlive, true);
    actions[0].handler();
    assert.equal(opened, "notes-agent");

    const render = panels[0].component.setup();
    for (const callback of mount) callback();
    await Promise.resolve();
    const { tag, props } = render();
    assert.equal(tag, "iframe");
    assert.equal(props.sandbox, "allow-scripts allow-downloads");
    assert.match(props.srcdoc, /<style>body \{ margin: 0; }<\/style>/);
    assert.match(props.srcdoc, /window\.childBundle = true/);
    assert.match(props.srcdoc, /connect-src http:\/\/127\.0\.0\.1:43178/);
    assert.match(props.srcdoc, /"parentOrigin":"http:\/\/127\.0\.0\.1:8974"/);
    assert.doesNotMatch(props.srcdoc, /src="\/bundle\.js"/);

    const received = [];
    let closed = false;
    const port = { postMessage: value => received.push(value.note), close: () => { closed = true; } };
    const event = {
      source: frame.contentWindow, origin: "null", ports: [port],
      data: { type: "notes-agent:ready", nonce: "local-1" },
    };
    const handshake = listeners.get("message");
    handshake({ ...event, source: {} });
    handshake({ ...event, origin: "http://127.0.0.1:43178" });
    handshake({ ...event, data: { ...event.data, nonce: "wrong" } });
    handshake({ ...event, ports: [] });
    assert.equal(received.length, 0);
    handshake(event);
    assert.equal(received[0].text, "unsaved\nA");
    const firstId = received[0].id;

    selection = "selected";
    content = "unsaved edited\nA";
    version++;
    editorEvents.get("onDidChangeModelContent")();
    editorEvents.get("onDidChangeCursorSelection")();
    runTimers();
    assert.equal(received.length, 2);
    assert.equal(received[1].id, firstId);
    assert.equal(received[1].selection, selection);
    assert.equal(received[1].text, content);

    previewEvents.get("selectionchange")();
    runTimers();
    assert.equal(received.at(-1).text, content);
    assert.equal(received.at(-1).selection, "selected preview");

    store.state.currentFile = { ...original, path: "/B.md", name: "B.md" };
    editorEvents.get("onDidChangeModel")();
    runTimers();
    assert.equal(received.at(-1), null);
    model.uri = "/B.md";
    content = "file B";
    version++;
    selection = "";
    editorEvents.get("onDidChangeModel")();
    runTimers();
    assert.equal(received.at(-1).title, "B.md");
    assert.notEqual(received.at(-1).id, firstId);
    assert.equal(render().props.srcdoc, props.srcdoc);

    for (const callback of unmount) callback();
    assert.equal(listeners.size, 0);
    assert.equal(editorEvents.size, 0);
    assert.equal(previewEvents.size, 0);
    assert.equal(hooks.size, 0);
    assert.equal(closed, true);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
