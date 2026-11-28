function registerNotesAgent({ apiOrigin, token, html }) {
  const panelName = "notes-agent";
  const title = "笔记 Agent";

  window.registerPlugin({
    name: panelName,
    register(ctx) {
      const sidebar = ctx.workbench.ContentRightSide;
      const { h, ref, watch, onMounted, onActivated, onUnmounted } = ctx.lib.vue;
      if (ctx.args.MODE !== "normal" || !sidebar?.registerPanel) return;

      const noteIds = new Map();
      sidebar.registerPanel({
        name: panelName,
        displayName: title,
        keepAlive: true,
        component: {
          name: "NotesAgent",
          setup() {
            const frame = ref(null);
            const nonce = window.crypto.randomUUID();
            const config = JSON.stringify({
              apiOrigin, token, parentOrigin: window.location.origin, nonce,
            }).replaceAll("<", "\\u003c");
            const policy = [
              "default-src 'none'",
              `script-src 'nonce-${nonce}'`,
              "style-src 'unsafe-inline'",
              `connect-src ${apiOrigin}`,
              "img-src data: blob:",
              "font-src data:",
              "base-uri 'none'",
              "form-action 'none'",
            ].join("; ");
            const srcdoc = html.replaceAll("__NOTES_AGENT_NONCE__", nonce).replace(/<head\b[^>]*>/i, head =>
              `${head}<meta http-equiv="Content-Security-Policy" content="${policy}">` +
              `<script nonce="${nonce}">window.__notesAgentEmbed = Object.freeze(${config});</script>`
            );
            let port;
            let timer;
            let disposed = false;
            let modelSubscriptions = [];
            let snapshot;
            let previewDocument;
            let previewSelection;

            function currentNote() {
              const doc = ctx.store.state.currentFile;
              if (!doc?.status || !ctx.doc.isMarkdownFile(doc) || !ctx.editor.isDefault()) return null;
              const editor = ctx.editor.getEditor();
              const model = editor?.getModel();
              const uri = ctx.doc.toUri(doc);
              if (!model || model.isDisposed() || model.uri.toString() !== uri) return null;

              if (!noteIds.has(uri)) noteIds.set(uri, window.crypto.randomUUID());
              const version = model.getVersionId();
              if (snapshot?.model !== model || snapshot.version !== version) {
                snapshot = { model, version, text: model.getValue() };
              }
              const range = editor.getSelection();
              const editorSelection = range && ctx.store.state.showEditor !== false ? model.getValueInRange(range) : "";
              const selection = previewSelection?.uri === uri ? previewSelection.text : editorSelection;
              return {
                id: noteIds.get(uri),
                title: doc.name || doc.path?.split("/").at(-1) || "未命名笔记",
                text: snapshot.text,
                ...(selection ? { selection } : {}),
              };
            }

            function publish() {
              if (!port) return;
              const note = currentNote();
              if (!note) snapshot = undefined;
              port.postMessage({ type: "notes-agent:context", note });
            }

            function scheduleContext() {
              clearTimeout(timer);
              if (port) timer = setTimeout(publish, 60);
            }

            function capturePreviewSelection() {
              const selection = previewDocument?.getSelection();
              const root = ctx.view.getViewDom();
              const doc = ctx.view.getRenderEnv()?.file;
              if (doc && root?.ownerDocument === previewDocument && selection?.rangeCount &&
                  root.contains(selection.anchorNode) && root.contains(selection.focusNode)) {
                previewSelection = { uri: ctx.doc.toUri(doc), text: selection.toString() };
              } else {
                previewSelection = undefined;
              }
              scheduleContext();
            }

            function onPreviewSelectionChange() {
              if (previewDocument?.hasFocus()) capturePreviewSelection();
            }

            function detachPreview() {
              previewDocument?.removeEventListener("selectionchange", onPreviewSelectionChange);
              previewDocument?.removeEventListener("pointerup", capturePreviewSelection);
              previewDocument = undefined;
              previewSelection = undefined;
            }

            function onPreviewReady({ iframe }) {
              const document = iframe.contentDocument;
              if (disposed || !document || document === previewDocument) return;
              detachPreview();
              previewDocument = document;
              document.addEventListener("selectionchange", onPreviewSelectionChange);
              document.addEventListener("pointerup", capturePreviewSelection);
            }

            function connect(event) {
              if (event.source !== frame.value?.contentWindow ||
                  event.origin !== "null" ||
                  event.data?.type !== "notes-agent:ready" ||
                  event.data.nonce !== nonce ||
                  event.ports.length !== 1) return;

              // The transferred port belongs to this srcdoc document, even if the iframe later navigates.
              port?.close();
              port = event.ports[0];
              publish();
            }

            onMounted(() => {
              window.addEventListener("message", connect);
              if (ctx.view?.getRenderIframe) {
                ctx.registerHook("VIEW_RENDER_IFRAME_READY", onPreviewReady);
                void ctx.view.getRenderIframe().then(iframe => onPreviewReady({ iframe }), () => {});
              }
              void ctx.editor.whenEditorReady().then(({ editor }) => {
                if (disposed) return;
                modelSubscriptions = [
                  editor.onDidChangeModel(() => {
                    previewSelection = undefined;
                    scheduleContext();
                  }),
                  editor.onDidChangeModelContent(scheduleContext),
                  editor.onDidChangeCursorSelection(() => {
                    if (editor.hasTextFocus()) previewSelection = undefined;
                    scheduleContext();
                  }),
                  editor.onDidFocusEditorText(() => {
                    previewSelection = undefined;
                    scheduleContext();
                  }),
                ];
                scheduleContext();
              }, () => {});
            });
            watch(() => [
              ctx.store.state.currentFile,
              ctx.store.state.currentFile?.status,
              ctx.store.state.editor,
            ], scheduleContext, { flush: "post" });
            onActivated(scheduleContext);
            onUnmounted(() => {
              disposed = true;
              clearTimeout(timer);
              window.removeEventListener("message", connect);
              for (const subscription of modelSubscriptions) subscription.dispose();
              if (ctx.view?.getRenderIframe) ctx.removeHook("VIEW_RENDER_IFRAME_READY", onPreviewReady);
              detachPreview();
              port?.close();
            });

            return () => h("iframe", {
              ref: frame,
              title,
              srcdoc,
              sandbox: "allow-scripts allow-downloads",
              style: { display: "block", border: 0, width: "100%", height: "100%" },
            });
          },
        },
      });

      const open = () => sidebar.show(panelName);
      ctx.action.registerAction({
        name: "notes-agent.open",
        description: "打开独立笔记 Agent",
        forUser: true,
        handler: open,
      });
      ctx.statusBar.tapMenus(menus => {
        menus[panelName] = { id: panelName, position: "right", title, onClick: open };
      });
    },
  });
}
