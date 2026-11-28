import AppKit
import Combine
import MdAICore
import SwiftUI
import WebKit

@MainActor
public final class NotesContentController: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate,
    WKScriptMessageHandler, NSWindowDelegate {
    public static let shared = NotesContentController()

    public struct Document: Identifiable {
        public var id: URL { file }
        public let file: URL
        public let isMarkdown: Bool
        fileprivate let repo: String
        fileprivate let docPath: String
        fileprivate let encrypted: Bool

        fileprivate var preview: [String: Any] {
            ["path": file.path, "title": file.lastPathComponent, "repo": repo,
             "docPath": docPath, "encrypted": encrypted]
        }
    }

    @Published public private(set) var documents: [Document] = []
    private var sourceModes: [URL: Bool] = [:]
    @Published public private(set) var document: Document?
    @Published public private(set) var webView: WKWebView?
    @Published public private(set) var editingSource = false
    @Published public private(set) var editMode = false
    @Published public private(set) var switchingPreviewDocument = false
    @Published public private(set) var codexVisible = false
    @Published public private(set) var extensionManagerVisible = false
    @Published public private(set) var reloading = false
    @Published public var showsDocument = false
    @Published public private(set) var quitReveal = UUID()
    public private(set) var preparingToQuit = false
    private let pluginContextChanged = PassthroughSubject<Void, Never>()
    public var pluginContextChanges: AnyPublisher<Void, Never> {
        pluginContextChanged.eraseToAnyPublisher()
    }

    private var service: Process?
    private var keepAlive: Pipe?
    private var log: FileHandle?
    private var origin: URL?
    private var codexToken: String?
    private var ready = false
    private var pendingOpen: Task<Void, Error>?
    private var pendingWorkspace: Task<Void, Error>?
    private var pendingService: Task<Void, Error>?
    private var requestID = UUID()
    private var scriptSelections: [UUID?: ScriptSelectionLease] = [:]
    private var changingEditMode = false
    private var closingTab = false
    private var toolWindows: [ToolPane: NSWindow] = [:]
    private var marketNeedsReload = false
    private var marketRevision = 0

    private var markdownPreviews: [[String: Any]] { documents.filter(\.isMarkdown).map(\.preview) }

    private struct ScriptSelection {
        let token: String
        let requestID: UUID
        let path: String
        let modelID: String
        let version: Int
        let start: Int
        let end: Int
        let text: String
        let scope: PluginEditScope
        let kind: String
    }

    private enum ScriptSelectionLease {
        case capturing(UUID)
        case captured(ScriptSelection)
    }

    private enum ToolPane: String {
        case settings, market

        var title: String { self == .market ? "Yank Note 扩展市场" : "Yank Note 设置" }
        var defaultSize: NSSize { self == .market ? NSSize(width: 960, height: 700) : NSSize(width: 860, height: 655) }
        var minimumSize: NSSize { self == .market ? NSSize(width: 640, height: 470) : NSSize(width: 590, height: 450) }
    }

    public var runtimeURL: URL? {
        let bundled = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/MdAINotesRuntime.app")
        return FileManager.default.fileExists(atPath: bundled.path) ? bundled : nil
    }

    public func open(_ file: URL) async throws {
        let previous = pendingOpen
        let id = UUID()
        requestID = id
        scriptSelections.removeAll()
        let task = Task { @MainActor in
            _ = try? await previous?.value
            try await performOpen(file)
        }
        pendingOpen = task
        defer { if requestID == id { pendingOpen = nil } }
        try await task.value
    }

    private func performOpen(_ file: URL) async throws {
        try await prepareWorkspace(initialFile: file)
        guard let view = webView else { throw failure("无法加载笔记编辑器。") }
        if document?.file == file {
            showsDocument = true
            return
        }

        let result = try await view.callAsyncJavaScript("""
            const ctx = window.ctx;
            await ctx.doc.switchDocByPath(path);
            const file = ctx.store.state.currentFile;
            if (file?.absolutePath !== path || (file.plain && !file.status)) {
                throw new Error("未能打开这个文件");
            }
            const markdown = ctx.doc.isMarkdownFile(file);
            const source = markdown ? preferredSource : !!file.plain;
            const split = editMode && markdown;
            const preview = { path, title, repo: file.repo, docPath: file.path, encrypted: ctx.doc.isEncrypted(file) };
            if (split) {
                const index = previews.findIndex(item => item.path === path);
                if (index === -1) previews.push(preview);
                else previews[index] = preview;
            }
            window.__pmasterSetDocumentLayout(source, split, previews, path);
            return { markdown, source, ...preview };
            """, arguments: ["path": file.path, "title": file.lastPathComponent,
                             "preferredSource": sourceModes[file] ?? false, "editMode": editMode,
                             "previews": editMode ? markdownPreviews : []], in: nil, contentWorld: .page)
        guard let info = result as? [String: Any], let markdown = info["markdown"] as? Bool,
              let source = info["source"] as? Bool, let repo = info["repo"] as? String,
              let docPath = info["docPath"] as? String, let encrypted = info["encrypted"] as? Bool else {
            throw failure("未能打开文件，请查看笔记中的提示。")
        }
        editingSource = source
        if !markdown { editMode = false }
        let opened = Document(file: file, isMarkdown: markdown, repo: repo, docPath: docPath, encrypted: encrypted)
        if let index = documents.firstIndex(where: { $0.file == file }) { documents[index] = opened }
        else { documents.append(opened) }
        sourceModes[file] = source
        document = opened
        showsDocument = true
    }

    private func prepareWorkspace(initialFile: URL? = nil) async throws {
        if let pendingWorkspace {
            try await pendingWorkspace.value
            return
        }
        if ready, webView != nil, service?.isRunning == true { return }
        let task = Task { @MainActor in try await loadWorkspace(initialFile: initialFile) }
        pendingWorkspace = task
        defer { pendingWorkspace = nil }
        try await task.value
    }

    private func loadWorkspace(initialFile: URL?) async throws {
        try await prepareService()
        if webView == nil {
            let view = makeWebView(workspace: true)
            webView = view
            view.load(URLRequest(url: try workspaceURL(file: initialFile)))
        }
        guard let view = webView else { throw failure("无法加载笔记编辑器。") }
        if !ready {
            do {
                try await waitForRenderer(view)
                _ = try await view.evaluateJavaScript(Self.observeSidebar)
                ready = true
            } catch {
                discardMainRenderer()
                throw error
            }
        }
    }

    private func prepareService() async throws {
        if let pendingService {
            try await pendingService.value
            return
        }
        if origin != nil, service?.isRunning == true { return }
        shutdown()
        let task = Task { @MainActor in origin = try await startService() }
        pendingService = task
        defer { pendingService = nil }
        try await task.value
    }

    private func workspaceURL(file: URL? = nil, pane: ToolPane? = nil) throws -> URL {
        guard let origin, var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw failure("笔记服务地址无效。")
        }
        var query = [URLQueryItem(name: "pmaster", value: "1"),
                     URLQueryItem(name: "init-repo", value: "__root__/")]
        if let file { query.append(URLQueryItem(name: "init-file", value: file.path)) }
        if let pane { query.append(URLQueryItem(name: "newapp3-pane", value: pane.rawValue)) }
        components.queryItems = query
        guard let url = components.url else { throw failure("笔记服务地址无效。") }
        return url
    }

    private func makeWebView(workspace: Bool = false) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let scripts = configuration.userContentController
        scripts.add(NotesMessageRelay(self), name: "newApp3Notes")
        if workspace, let codexToken, let port = origin?.port {
            scripts.addUserScript(WKUserScript(source: """
                if (location.origin === 'http://127.0.0.1:\(port)' && location.pathname === '/') {
                    Object.defineProperty(window, '__newApp3CodexToken', { value: '\(codexToken)' });
                }
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        scripts.addUserScript(WKUserScript(
            source: Self.embeddedAppearance, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isInspectable = true
        return view
    }

    private func waitForRenderer(_ view: WKWebView) async throws {
        try await waitUntil(timeout: 30) {
            (try? await view.evaluateJavaScript("window.__pmasterReady === true")) as? Bool == true
        }
    }

    public func toggleCodex() async throws {
        try await prepareWorkspace()
        try await setCodexVisible(!codexVisible)
    }

    private func setCodexVisible(_ visible: Bool) async throws {
        guard let webView else { return }
        if visible {
            try await waitUntil(timeout: 8) {
                (try? await webView.evaluateJavaScript("""
                    window.ctx?.workbench.ContentRightSide.getAllPanels().some(panel => panel.name === 'codex-sidebar')
                    """)) as? Bool == true
            }
        }
        _ = try await webView.callAsyncJavaScript("""
            const side = window.ctx.workbench.ContentRightSide;
            if (visible) side.show('codex-sidebar');
            else side.hide();
            return true;
            """, arguments: ["visible": visible], in: nil, contentWorld: .page)
        codexVisible = visible
    }

    public func openExtensions() async throws {
        try await openToolWindow(.market)
    }

    public func openSettings() async throws {
        try await openToolWindow(.settings)
    }

    private func openToolWindow(_ pane: ToolPane, extensionID: String? = nil) async throws {
        try await prepareService()
        if let window = toolWindows[pane] {
            window.makeKeyAndOrderFront(nil)
            if let extensionID, let view = window.contentView as? WKWebView {
                try await showMarket(in: view, window: window, extensionID: extensionID)
            }
            return
        }
        let url = try workspaceURL(pane: pane)
        let view = makeWebView()
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: pane.defaultSize),
                              styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = pane.title
        window.minSize = pane.minimumSize
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = view
        toolWindows[pane] = window
        let frameName = "MdAI.Notes.\(pane.rawValue)"
        if !window.setFrameUsingName(frameName) { window.center() }
        window.setFrameAutosaveName(frameName)
        if pane == .market { extensionManagerVisible = true }
        view.load(URLRequest(url: url))
        window.makeKeyAndOrderFront(nil)
        do {
            if pane == .market {
                try await showMarket(in: view, window: window, extensionID: extensionID)
            } else {
                try await waitForToolRenderer(pane, in: view, window: window)
                _ = try await view.evaluateJavaScript("""
                    (() => {
                        const ctx = window.ctx;
                        ctx.setting.showSettingPanel();
                        ctx.store.watch(() => ctx.store.state.showSetting, visible => {
                            if (!visible) window.__newApp3Report('settingsClosed');
                        });
                        return true;
                    })()
                    """)
            }
        } catch {
            guard toolWindows[pane] === window else { return }
            window.close()
            throw error
        }
    }

    private func waitForToolRenderer(_ pane: ToolPane, in view: WKWebView, window: NSWindow) async throws {
        try await waitUntil(timeout: 30) {
            guard self.toolWindows[pane] === window else { throw CancellationError() }
            return (try? await view.evaluateJavaScript("window.__pmasterReady === true")) as? Bool == true
        }
    }

    private func showMarket(in view: WKWebView, window: NSWindow, extensionID: String?) async throws {
        try await waitForToolRenderer(.market, in: view, window: window)
        let id: Any = extensionID.map { $0 as Any } ?? NSNull()
        _ = try await view.callAsyncJavaScript("""
            const ctx = window.ctx;
            ctx.action.getActionHandler('extension.market-reload-state')(needed);
            ctx.showExtensionManager(extensionID ?? undefined);
            return true;
            """, arguments: ["needed": marketNeedsReload, "extensionID": id], in: nil, contentWorld: .page)
    }

    private func refreshMarketReloadIndicator() async {
        guard let market = toolWindows[.market]?.contentView as? WKWebView else { return }
        _ = try? await market.callAsyncJavaScript(
            "window.ctx.action.getActionHandler('extension.market-reload-state')(needed); return true;",
            arguments: ["needed": marketNeedsReload], in: nil, contentWorld: .page)
    }

    public func reloadEditor() async throws {
        guard !reloading else { return }
        reloading = true
        defer { reloading = false }
        _ = try? await pendingOpen?.value
        try await ensureCurrentFileSaved()
        let previousFile = document?.file
        let restoreCodex = codexVisible
        let revision = marketRevision
        if let webView {
            _ = try? await webView.callAsyncJavaScript("await window.__newApp3CloseCodex?.(); return true;",
                                                      arguments: [:], in: nil, contentWorld: .page)
        }
        discardMainRenderer()
        document = nil
        showsDocument = false
        if let previousFile { try await performOpen(previousFile) }
        else { try await prepareWorkspace() }
        if restoreCodex { try await setCodexVisible(true) }
        if revision == marketRevision { marketNeedsReload = false }
        await refreshMarketReloadIndicator()
    }

    public func showSource(_ source: Bool) async throws {
        guard !editMode, document?.isMarkdown == true, let webView else { return }
        _ = try await webView.callAsyncJavaScript("window.__pmasterShowSource(source); return true;",
                                                  arguments: ["source": source], in: nil, contentWorld: .page)
        editingSource = source
        if let file = document?.file { sourceModes[file] = source }
    }

    public func setEditMode(_ enabled: Bool) async throws {
        guard enabled != editMode, !changingEditMode, let document, document.isMarkdown, let webView else { return }
        changingEditMode = true
        defer { changingEditMode = false }
        _ = try await webView.callAsyncJavaScript("""
            window.__pmasterSetDocumentLayout(source, enabled, previews, path);
            return true;
            """, arguments: ["source": editingSource, "enabled": enabled,
                             "previews": enabled ? markdownPreviews : [], "path": document.file.path],
            in: nil, contentWorld: .page)
        editMode = enabled
    }

    public enum PluginEditScope: String {
        case script, selection, cursor, document
    }

    public struct PluginEditTarget {
        public let text: String
        public let token: String
        public let file: URL
        public let revision: String
        public let position: [String: Any]?
    }

    public func captureScriptSelection(scope: PluginEditScope = .script, owner: UUID? = nil) async throws -> PluginEditTarget {
        let (file, view) = try scriptEditorTarget()
        let request = requestID
        let capture = UUID()
        scriptSelections[owner] = .capturing(capture)
        defer {
            if case .capturing(let pending)? = scriptSelections[owner], pending == capture {
                scriptSelections[owner] = nil
            }
        }
        let reply = try await view.callAsyncJavaScript(Self.scriptEditorState + "\n" + """
            let position;
            if (scope === 'cursor') {
                const { lineNumber: line, column } = range.getStartPosition();
                const content = model.getValue();
                position = { line, column, before: content.slice(Math.max(0, start - 500), start),
                    after: content.slice(start, start + 500) };
            }
            return { modelID: model.id, version: model.getVersionId(), start, end, kind,
                text: model.getValueInRange(range), revision: pluginSelectionRevision(selection),
                ...(position ? { position } : {}) };
            """, arguments: ["path": file.path, "scope": scope.rawValue], in: nil, contentWorld: .page)
        try checkScriptTarget(file: file, view: view, request: request)
        guard case .capturing(let pending)? = scriptSelections[owner], pending == capture else {
            throw failure("编辑目标已变化，请重新选择目标内容。")
        }
        let selection = try scriptEditorReply(reply)
        guard let modelID = selection["modelID"] as? String, let version = selection["version"] as? Int,
              let start = selection["start"] as? Int, let end = selection["end"] as? Int,
              let text = selection["text"] as? String, let kind = selection["kind"] as? String,
              let revision = selection["revision"] as? String else {
            throw failure("无法取得当前的 Markdown 编辑范围。")
        }
        let token = capture.uuidString
        scriptSelections[owner] = .captured(ScriptSelection(
            token: token, requestID: request, path: file.path, modelID: modelID, version: version,
            start: start, end: end, text: text, scope: scope, kind: kind))
        return PluginEditTarget(text: text, token: token, file: file, revision: revision,
                                position: selection["position"] as? [String: Any])
    }

    public func invalidateScriptSelection(owner: UUID) {
        scriptSelections[owner] = nil
    }

    public func replaceScriptSelection(token: String, text: String, owner: UUID? = nil) async throws {
        let (file, view) = try scriptEditorTarget()
        guard case .captured(let selection)? = scriptSelections[owner],
              selection.token == token, selection.requestID == requestID,
              selection.path == file.path else {
            throw failure("编辑目标已变化，请重新选择目标内容。")
        }
        scriptSelections[owner] = nil
        var diskHash = ""
        if selection.scope != .script {
            diskHash = try await scriptDiskHash(file: file, view: view)
            try checkScriptTarget(file: file, view: view, request: selection.requestID)
        }
        let reply = try await view.callAsyncJavaScript(Self.scriptEditorState + "\n" + #"""
            if (scope !== 'script' && diskHash !== doc.contentHash) {
                return { error: '磁盘上的笔记已变化或无法写入，请重新载入笔记。' };
            }
            if (model.id !== modelID || model.getVersionId() !== version ||
                kind !== capturedKind || start !== capturedStart || end !== capturedEnd ||
                model.getValueInRange(range) !== original) {
                return { error: '正文、选区或光标已变化，请重新选择编辑范围。' };
            }
            const text = replacement.replace(/\r\n|\r|\n/g, model.getEOL());
            if (text === original) return { applied: true };
            editor.pushUndoStop();
            const applied = editor.executeEdits('pmaster-notes-plugin', [{ range, text }], () => {
                const first = model.getPositionAt(start === end || scope === 'document' ? start + text.length : start);
                const last = model.getPositionAt(start + text.length);
                return [new monaco.Selection(first.lineNumber, first.column, last.lineNumber, last.column)];
            });
            editor.pushUndoStop();
            return applied ? { applied: true } : { error: '无法应用这次修改。' };
            """#, arguments: ["path": file.path, "modelID": selection.modelID, "version": selection.version,
                               "capturedStart": selection.start, "capturedEnd": selection.end,
                               "capturedKind": selection.kind, "scope": selection.scope.rawValue,
                               "diskHash": diskHash,
                               "original": selection.text, "replacement": text], in: nil, contentWorld: .page)
        let result = try scriptEditorReply(reply)
        guard result["applied"] as? Bool == true else { throw failure("无法应用这次修改。") }
        if selection.scope == .script, view === webView, selection.requestID == requestID, showsDocument, document?.file == file {
            view.window?.makeFirstResponder(view)
            _ = try? await view.callAsyncJavaScript("""
                const ctx = window.ctx;
                if (ctx.store.state.currentFile?.absolutePath === path &&
                    ctx.editor.getEditor()?.getModel()?.id === modelID) ctx.editor.getEditor().focus();
                return true;
                """, arguments: ["path": file.path, "modelID": selection.modelID], in: nil, contentWorld: .page)
        }
    }

    private func scriptDiskHash(file: URL, view: WKWebView) async throws -> String {
        let reply = try await view.callAsyncJavaScript("""
            const doc = window.ctx?.store.state.currentFile;
            if (doc?.absolutePath !== path) return { error: '编辑目标已变化，请重新选择目标内容。' };
            try {
                const disk = await window.ctx.api.readFile({ repo: doc.repo, path: doc.path });
                if (disk?.writeable === true && typeof disk.hash === 'string' && disk.hash) return { hash: disk.hash };
            } catch {
                return { error: '无法核对磁盘上的笔记，请确认文件仍然存在。' };
            }
            return { error: '磁盘上的笔记无法写入。' };
            """, arguments: ["path": file.path], in: nil, contentWorld: .page)
        guard let hash = try scriptEditorReply(reply)["hash"] as? String else {
            throw failure("未能核对磁盘上的笔记。")
        }
        return hash
    }

    private func scriptEditorTarget() throws -> (file: URL, view: WKWebView) {
        guard ready, showsDocument, let document, document.isMarkdown, let webView else {
            throw failure("请先打开一篇 Markdown 笔记。")
        }
        guard pendingOpen == nil, !switchingPreviewDocument, !closingTab,
              !reloading, !changingEditMode, !preparingToQuit else {
            throw failure("编辑器正在切换，请稍后再试。")
        }
        return (document.file, webView)
    }

    private func checkScriptTarget(file: URL, view: WKWebView, request: UUID) throws {
        let target = try scriptEditorTarget()
        guard target.file == file, target.view === view, requestID == request else {
            throw failure("编辑目标已变化，请重新选择目标内容。")
        }
    }

    private func scriptEditorReply(_ reply: Any?) throws -> [String: Any] {
        guard let result = reply as? [String: Any] else { throw failure("插件未获得编辑器响应。") }
        if let message = result["error"] as? String { throw failure(message) }
        return result
    }

    private static let scriptEditorState = """
        const ctx = window.ctx;
        const state = ctx?.store.state;
        const doc = state?.currentFile;
        if (!doc?.status || doc.absolutePath !== path || !ctx.doc.isMarkdownFile(doc) || !ctx.editor.isDefault()) {
            return { error: '当前文档无法通过插件修改。' };
        }
        if (scope === 'script' && !state.showEditor) return { error: '请切换到源码或编辑模式，再使用格式脚本。' };
        const editor = ctx.editor.getEditor();
        const model = editor?.getModel();
        if (!model || model.isDisposed() || model.uri.toString() !== ctx.doc.toUri(doc)) {
            return { error: '编辑器正在切换，请稍后再试。' };
        }
        const monaco = ctx.editor.getMonaco();
        """ + "\n" + pluginSelectionState + "\n" + """
        if (!pluginEditorWritable) return { error: '当前笔记为只读。' };
        if (state.inComposition) return { error: '请先完成输入法组字。' };
        const selection = pluginEditRange(scope);
        const range = selection?.range;
        if (!range) {
            const errors = {
                cursor: '请在源码中放置光标，或选中一段可定位的预览文字。',
                selection: '请选中一段可定位的正文。复杂预览选区可在源码中重新选择。',
                script: '请在源码中放置一个光标或选择一段文字。',
            };
            return { error: errors[scope] ?? '无法定位当前正文。' };
        }
        const kind = selection.kind;
        const start = model.getOffsetAt(range.getStartPosition());
        const end = model.getOffsetAt(range.getEndPosition());
        if (scope !== 'script' && end - start > pluginEditLimit) return { error: '编辑范围过长，请缩小后重试。' };
        """

    /// Closing a tab never removes its file entry or disk file.
    public func close(_ file: URL) async throws {
        guard let index = documents.firstIndex(where: { $0.file == file }) else { return }
        closingTab = true
        defer { closingTab = false }
        if document?.file == file {
            try await ensureCurrentFileSaved()
            let remaining = documents.filter { $0.file != file }
            if !remaining.isEmpty {
                try await open(remaining[min(index, remaining.count - 1)].file)
            } else {
                _ = try await webView?.callAsyncJavaScript("""
                    await window.ctx.doc.switchDoc(null);
                    window.__newApp3SetEditMode?.(false, [], '');
                    return true;
                    """, arguments: [:], in: nil, contentWorld: .page)
                editMode = false
                document = nil
                showsDocument = false
            }
        }
        _ = try await webView?.callAsyncJavaScript("""
            const ctx = window.ctx;
            const tab = ctx.store.state.tabs.find(tab => {
                const file = tab.payload?.file;
                return file?.absolutePath === path || (file?.repo === '__root__' && file.path === path);
            });
            if (tab) ctx.action.getActionHandler('file-tabs.close-tabs')([tab.key]);
            return true;
            """, arguments: ["path": file.path], in: nil, contentWorld: .page)
        documents.removeAll { $0.file == file }
        sourceModes.removeValue(forKey: file)
        if editMode, let document, let webView {
            _ = try await webView.callAsyncJavaScript(
                "window.__newApp3SetEditMode(true, previews, path); return true;",
                arguments: ["previews": markdownPreviews, "path": document.file.path],
                in: nil, contentWorld: .page)
        }
    }

    private static let embeddedAppearance = """
        (() => {
            const pane = new URLSearchParams(location.search).get('newapp3-pane');
            document.documentElement.dataset.newapp3Pane =
                ['settings', 'market'].includes(pane) ? pane : 'workspace';
            window.__newApp3Report = (action, value = null) => {
                window.webkit?.messageHandlers.newApp3Notes.postMessage({ action, value });
            };
            window.__newApp3Reload = () => window.__newApp3Report('reload');
            const style = document.createElement('style');
            style.textContent = '.layout > .header, .layout > .footer, .layout > .main > .left,' +
                '.layout .right-before, .layout .terminal, html[data-newapp3-pane="settings"] .layout,' +
                'html[data-newapp3-pane="market"] .layout' +
                ' { display: none !important; }' +
                'html[data-newapp3-pane="settings"] .editor-wrapper { width: min(920px, calc(100vw - 28px)); }' +
                'html[data-newapp3-pane="settings"] .mask-wrapper:has(.editor-wrapper) { padding-top: 16px; }';
            document.head.appendChild(style);
            window.__pmasterSetDocumentLayout = (source, split, files, path) => {
                if (split) window.__newApp3SetEditMode(true, files, path);
                else window.__newApp3SetEditMode?.(false, [], '');
                window.__pmasterShowSource(source, split);
            };
            window.__pmasterShowSource = (source, split = false) => {
                const ctx = window.ctx;
                const state = ctx.store.state;
                state.showSide = false;
                state.showEditor = source || split;
                state.showView = !source || split;
                ctx.layout.emitResize();
                ctx.lib.vue.nextTick(() => {
                    if (source || split) ctx.editor.getEditor()?.focus();
                    if (!source || split) ctx.view.render();
                });
            };
        })();
        """

    private static let observeSidebar = """
        (() => {
            const ctx = window.ctx;
            if (!window.__newApp3SidebarObserved) {
                window.__newApp3SidebarObserved = true;
                ctx.store.watch(() => ctx.store.state.showContentRightSide &&
                    ctx.store.state.currentRightSidePanel === 'codex-sidebar',
                    visible => window.__newApp3Report('codexVisible', visible), { immediate: true });
            }
            return true;
        })()
        """

    private func startService() async throws -> URL {
        guard let runtime = runtimeURL else { throw failure("笔记组件尚未构建，请运行 make package。") }
        let data = NotesPaths.applicationSupport.appendingPathComponent("NotesWindow", isDirectory: true)
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
        let handshake = data.appendingPathComponent("ready-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: handshake) }
        let logURL = data.appendingPathComponent("service.log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        let handle = try FileHandle(forWritingTo: logURL)
        let process = Process()
        process.executableURL = runtime.appendingPathComponent("Contents/MacOS/Yank Note")
        process.arguments = ["--ready-file=\(handshake.path)", "--data-dir=\(data.path)",
                             "--user-data-dir=\(data.appendingPathComponent("runtime").path)"]
        var environment = ProcessInfo.processInfo.environment
        environment.removeValue(forKey: "ELECTRON_RUN_AS_NODE")
        environment.removeValue(forKey: "NODE_OPTIONS")
        let token = UUID().uuidString + UUID().uuidString
        codexToken = token
        environment["NEWAPP3_CODEX_TOKEN"] = token
        process.environment = environment
        process.currentDirectoryURL = data
        let pipe = Pipe()
        process.standardInput = pipe
        process.standardOutput = handle
        process.standardError = handle
        log = handle
        keepAlive = pipe
        service = process
        do {
            try process.run()
            try await waitUntil(timeout: 15) {
                guard process.isRunning else { throw self.failure("笔记服务启动失败，请查看 \(logURL.path)") }
                return FileManager.default.fileExists(atPath: handshake.path)
            }
            let reply = try JSONDecoder().decode(ServiceReply.self, from: Data(contentsOf: handshake))
            guard reply.url.host == "127.0.0.1", reply.url.scheme == "http" else { throw failure("笔记服务地址无效。") }
            return reply.url
        } catch {
            shutdown()
            throw error
        }
    }

    private struct ServiceReply: Decodable { let url: URL }

    private func waitUntil(timeout: TimeInterval, condition: () async throws -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if try await condition() { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw failure("笔记编辑器启动超时，请重试。")
    }

    public func ensureCurrentFileSaved() async throws {
        guard ready, let webView else { return }
        _ = try await webView.callAsyncJavaScript("await window.ctx.doc.ensureCurrentFileSaved(); return true;",
                                                 arguments: [:], in: nil, contentWorld: .page)
    }

    public func prepareToQuit(revealWorkspace: () -> Void) async -> Bool {
        _ = try? await pendingOpen?.value
        _ = try? await pendingWorkspace?.value
        _ = try? await pendingService?.value
        guard ready, let webView else { return true }
        do {
            let saved = try await webView.evaluateJavaScript("window.ctx.store.getters.isSaved.value") as? Bool
            if saved != true {
                preparingToQuit = true
                showsDocument = true
                quitReveal = UUID()
                revealWorkspace()
            }
            defer { preparingToQuit = false }
            try await ensureCurrentFileSaved()
            return true
        } catch { return false }
    }

    public func shutdown() {
        discardMainRenderer()
        for window in Array(toolWindows.values) { window.close() }
        marketNeedsReload = false
        document = nil
        documents = []
        editMode = false
        sourceModes = [:]
        // Closing stdin lets the bundled service quit even if the parent exits.
        try? keepAlive?.fileHandleForWriting.close()
        if service?.isRunning == true { service?.terminate() }
        keepAlive = nil
        service = nil
        try? log?.close()
        log = nil
        origin = nil
        codexToken = nil
    }

    private func discardMainRenderer() {
        ready = false
        scriptSelections.removeAll()
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "newApp3Notes")
        showsDocument = false
        codexVisible = false
        webView = nil
    }

    public func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow,
              let pane = toolWindows.first(where: { $0.value === window })?.key else { return }
        if let view = window.contentView as? WKWebView {
            view.stopLoading()
            view.configuration.userContentController.removeScriptMessageHandler(forName: "newApp3Notes")
            view.navigationDelegate = nil
            view.uiDelegate = nil
        }
        window.contentView = nil
        toolWindows.removeValue(forKey: pane)
        if pane == .market { extensionManagerVisible = false }
        if pane == .settings, ready, !reloading, let webView {
            Task { _ = try? await webView.evaluateJavaScript("window.ctx.setting.fetchSettings(); true") }
        }
    }

    public func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo
        let caller = frame.securityOrigin
        guard frame.isMainFrame, caller.host == origin?.host, caller.port == origin?.port,
              caller.protocol == origin?.scheme, let body = message.body as? [String: Any],
              let action = body["action"] as? String, let callerView = message.webView else { return }
        if callerView === webView {
            switch action {
            case "codexVisible":
                if let visible = body["value"] as? Bool { codexVisible = visible }
            case "openMarket":
                let id = body["value"] as? String
                Task {
                    do { try await openToolWindow(.market, extensionID: id) }
                    catch is CancellationError {}
                    catch { await showRendererError(error, in: webView?.window) }
                }
            case "reload":
                reloadFromRenderer()
            case "selectPreview":
                if let path = body["value"] as? String { selectPreview(path) }
            case "pluginContextChanged":
                pluginContextChanged.send()
            default: return
            }
        } else if let window = toolWindows[.settings], callerView === window.contentView {
            if action == "settingsClosed" { window.close() }
            if action == "reload" {
                window.close()
                reloadFromRenderer()
            }
        } else if let window = toolWindows[.market], callerView === window.contentView {
            switch action {
            case "marketVisible":
                if body["value"] as? Bool == false { window.close() }
            case "marketChanged":
                marketRevision += 1
                marketNeedsReload = webView != nil
                Task { await refreshMarketReloadIndicator() }
            case "reload":
                reloadFromRenderer(in: window)
            default: return
            }
        }
    }

    private func selectPreview(_ path: String) {
        guard editMode, showsDocument, !switchingPreviewDocument, !changingEditMode, !closingTab,
              pendingOpen == nil, !reloading, !preparingToQuit,
              let target = documents.first(where: { $0.isMarkdown && $0.file.path == path }),
              document?.file != target.file else { return }
        switchingPreviewDocument = true
        Task {
            defer { switchingPreviewDocument = false }
            do { try await open(target.file) }
            catch { /* Yank Note keeps the current document when a save is cancelled. */ }
        }
    }

    private func reloadFromRenderer(in window: NSWindow? = nil) {
        Task {
            do { try await reloadEditor() }
            catch { await showRendererError(error, in: window ?? webView?.window) }
        }
    }

    private func showRendererError(_ error: Error, in window: NSWindow?) async {
        let alert = NSAlert(error: error)
        if let window, window.isVisible { _ = await alert.beginSheetModal(for: window) }
        else { alert.runModal() }
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let window = toolWindows.values.first(where: { $0.contentView === webView }) {
            window.close()
            return
        }
        guard webView === self.webView else { return }
        // Recreate the web view on the next open after a renderer crash.
        shutdown()
    }

    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.host == origin?.host && url.port == origin?.port && url.scheme == origin?.scheme {
            decisionHandler(.allow)
        } else if navigationAction.targetFrame?.isMainFrame == false,
                  ["about:srcdoc", "about:blank"].contains(url.absoluteString) {
            decisionHandler(.allow)
        } else {
            if navigationAction.navigationType == .linkActivated,
               ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        }
    }

    public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, ["http", "https", "mailto"].contains(url.scheme ?? ""),
           url.host != origin?.host {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    public func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let caller = frame.securityOrigin
        guard webView === self.webView, frame.isMainFrame, caller.protocol == origin?.scheme,
              caller.host == origin?.host, caller.port == origin?.port else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        if let window = webView.window {
            panel.beginSheetModal(for: window) { result in
                completionHandler(result == .OK ? panel.urls : nil)
            }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.urls : nil)
        }
    }

    public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.runModal(); completionHandler()
    }

    public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                        initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = message
        alert.addButton(withTitle: "确定"); alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    private func failure(_ description: String) -> NSError {
        NSError(domain: "MdAI.NotesContent", code: 1, userInfo: [NSLocalizedDescriptionKey: description])
    }
}

@MainActor
private final class NotesMessageRelay: NSObject, WKScriptMessageHandler {
    weak var target: NotesContentController?

    init(_ target: NotesContentController) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

public struct NotesEditorView: NSViewRepresentable {
    let webView: WKWebView
    let isVisible: Bool

    public init(webView: WKWebView, isVisible: Bool) {
        self.webView = webView
        self.isVisible = isVisible
    }

    public func makeNSView(context: Context) -> WKWebView { webView }

    public func updateNSView(_ view: WKWebView, context: Context) {
        if !isVisible, let window = view.window,
           let responder = window.firstResponder as? NSView, responder.isDescendant(of: view) {
            window.makeFirstResponder(nil)
        }
        view.isHidden = !isVisible
    }
}
