import AppKit
import CryptoKit
import SwiftUI
import NotesContentFeature

struct NotesImportFeedback: Identifiable {
    let id = UUID()
    let target: UUID?
    let result: NotesImportResult
    let message: String
}

public struct NotesManagerView: View {
    @StateObject private var library = NotesLibrary.shared
    @StateObject private var pluginCatalog = NotesPluginCatalog()
    @ObservedObject private var editor = NotesContentController.shared
    @State private var openedPlugins: [String: OpenedPlugin] = [:]
    @State private var activePluginIDs: [NotesPluginSlot: String] = [:]
    @State private var pluginPageVisible = false
    @State private var pluginError: String?
    @State private var selectedCategory: UUID?
    @State private var pendingFile: URL?
    @State private var pendingTool: WorkspaceTool?
    @State private var changingDocument = false
    @State private var importing = false
    @State private var importFeedback: NotesImportFeedback?
    @State private var tabStripOffset: CGFloat = 0
    private let launcher = NotesWindowLauncher()
    private let pluginRailWidth: CGFloat = 34
    private let minimumPluginWidth: CGFloat = 195
    private let isVisible: Bool
    private let closeRequest: UUID?

    private struct OpenedPlugin {
        let plugin: NotesPlugin
        let controller: NotesPluginPanelController
        let files: NotesPluginFiles
        let selectionOwner: UUID
    }

    private enum WorkspaceTool: Equatable {
        case extensions, settings, reload

        var progressTitle: LocalizedStringKey {
            switch self {
            case .extensions: "正在打开扩展市场…"
            case .settings: "正在打开笔记设置…"
            case .reload: "正在重载编辑器…"
            }
        }
    }

    public init(isVisible: Bool = true, closeRequest: UUID? = nil) {
        self.isVisible = isVisible
        self.closeRequest = closeRequest
    }
    private var busy: Bool {
        pendingFile != nil || pendingTool != nil || changingDocument || editor.reloading || editor.switchingPreviewDocument
    }

    private var progressTitle: LocalizedStringKey? {
        if let pendingTool { return pendingTool.progressTitle }
        if pendingFile != nil || editor.switchingPreviewDocument { return "正在打开笔记…" }
        if editor.reloading { return WorkspaceTool.reload.progressTitle }
        return nil
    }

    private var minimumDocumentWidth: CGFloat {
        activePluginIDs.count == 2 ? 230 : 270
    }

    private var minimumContentWidth: CGFloat {
        let panelCount = CGFloat(activePluginIDs.count)
        return max(400, pluginRailWidth + 1 + minimumDocumentWidth + panelCount * (minimumPluginWidth + 1))
    }

    public var body: some View {
        HSplitView {
            NotesFileSidebar(library: library, isVisible: isVisible, selectedCategory: $selectedCategory,
                             activeFile: editor.showsDocument ? editor.document?.file : nil,
                             importing: importing, importFeedback: importFeedback,
                             onOpen: openFile, onAdd: chooseItems, onDrop: receiveFiles,
                             onWorkspace: manageWorkspace, onFileAction: manageFile)
                .frame(minWidth: 220, idealWidth: 265, maxWidth: 360)
                .ignoresSafeArea(.container, edges: .top)
            content
                .frame(minWidth: minimumContentWidth, maxWidth: .infinity)
                .ignoresSafeArea(.container, edges: .top)
                .layoutPriority(1)
        }
        .task {
            refreshPlugins()
            await library.load()
        }
        .onChange(of: isVisible, initial: true) { _, visible in
            pluginPageVisible = visible
            if visible { notifyVisiblePlugins() }
        }
        .onReceive(editor.pluginContextChanges) { _ in
            notifyVisiblePlugins()
        }
        .onDisappear {
            for id in Array(openedPlugins.keys) { stopPlugin(id) }
        }
        .onChange(of: closeRequest) { _, request in
            guard request != nil, isVisible, let file = editor.document?.file else { return }
            closeTab(file)
        }
        .alert("笔记", isPresented: Binding(get: { library.error != nil },
            set: { if !$0 { library.error = nil } })) {
            Button("好", role: .cancel) {}
        } message: { Text(library.error ?? "") }
        .alert("笔记插件", isPresented: Binding(get: { pluginError != nil },
            set: { if !$0 { pluginError = nil } })) {
            Button("好", role: .cancel) {}
        } message: { Text(pluginError ?? "") }
    }

    private var content: some View {
        VStack(spacing: 0) {
            workspaceToolbar
            Divider()
            HStack(spacing: 0) {
                pluginRail
                Divider()
                HSplitView {
                    pluginPanel(in: .left)
                    documentContent.frame(minWidth: minimumDocumentWidth, maxWidth: .infinity)
                        .layoutPriority(1)
                    pluginPanel(in: .right)
                }
            }
        }
    }

    @ViewBuilder
    private func pluginPanel(in slot: NotesPluginSlot) -> some View {
        if let id = activePluginIDs[slot], let panel = openedPlugins[id] {
            NotesPluginPanel(plugin: panel.plugin, controller: panel.controller,
                             onClose: { hidePlugin(id) }, onReload: { reloadPlugin(id) })
                .id(id)
                .frame(minWidth: minimumPluginWidth, idealWidth: panel.plugin.preferredWidth, maxWidth: 640)
        }
    }

    private var documentContent: some View {
        let showsEditor = editor.webView != nil &&
            (editor.showsDocument || pendingFile != nil || pendingTool == .reload)
        return ZStack {
            if !showsEditor {
                ContentUnavailableView("打开笔记", systemImage: "doc.text",
                    description: Text("从左侧分类选择文件，在标签页中打开。"))
            }
            if let webView = editor.webView {
                NotesEditorView(webView: webView, isVisible: showsEditor && isVisible)
                    .id(ObjectIdentifier(webView))
                    .opacity(showsEditor ? 1 : 0)
                    .allowsHitTesting(showsEditor)
                    .accessibilityHidden(!showsEditor)
            }
            if let progressTitle, editor.documents.isEmpty {
                ProgressView(progressTitle)
                    .padding(16)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var pluginRail: some View {
        VStack(spacing: 0) {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 3) {
                    ForEach(pluginCatalog.plugins) { plugin in
                        let selected = activePluginIDs[plugin.slot] == plugin.id
                        Button {
                            if selected { hidePlugin(plugin.id) } else { openPlugin(plugin) }
                        } label: {
                            Label {
                                Text(plugin.name)
                            } icon: {
                                NotesPluginIcon(plugin: plugin, size: 23)
                            }
                            .labelStyle(.iconOnly)
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                            .frame(width: 28, height: 28)
                            .background(selected ? Color.accentColor.opacity(0.14) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 6))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .help(plugin.name)
                        .contextMenu {
                            Button("在访达中显示", systemImage: "folder") {
                                NSWorkspace.shared.activateFileViewerSelecting([plugin.directory])
                            }
                            if openedPlugins[plugin.id] != nil {
                                Button("退出插件", systemImage: "stop.circle") { stopPlugin(plugin.id) }
                            }
                        }
                    }
                }
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity)
            }
            Menu {
                Button("添加插件目录…", systemImage: "folder.badge.plus") { choosePluginDirectory() }
                Button("打开插件文件夹", systemImage: "folder") { revealPluginsDirectory() }
                Button("重新扫描插件", systemImage: "arrow.clockwise") { refreshPlugins() }
                if !pluginCatalog.registeredDirectories.isEmpty {
                    Menu("移除目录链接") {
                        ForEach(pluginCatalog.registeredDirectories, id: \.self) { directory in
                            Button(directory.lastPathComponent) {
                                pluginCatalog.removeDirectory(directory)
                                reconcilePlugins()
                            }
                        }
                    }
                }
                if !pluginCatalog.problems.isEmpty {
                    Button("查看加载错误", systemImage: "exclamationmark.circle") {
                        pluginError = pluginCatalog.problems.map {
                            "\($0.directory.lastPathComponent)  \($0.message)"
                        }.joined(separator: "\n")
                    }
                }
            } label: {
                Label("管理笔记插件", systemImage: "puzzlepiece.extension")
                    .labelStyle(.iconOnly)
                    .frame(width: 23, height: 28)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .help("管理笔记插件")
            .padding(.bottom, 5)
        }
        .frame(width: pluginRailWidth)
        .frame(maxHeight: .infinity)
        .background(.bar)
    }

    private var workspaceToolbar: some View {
        HStack(spacing: 8) {
            if editor.documents.isEmpty {
                Spacer(minLength: 0)
            } else {
                GeometryReader { geometry in
                    tabStrip(availableWidth: geometry.size.width)
                }
                .frame(height: 38)
                .layoutPriority(1)
            }
            if let progressTitle, !editor.documents.isEmpty {
                ProgressView().controlSize(.small).accessibilityLabel(progressTitle)
            }
            if editor.document?.isMarkdown == true {
                Picker("显示方式", selection: Binding(get: { editor.editingSource }, set: setSource)) {
                    Text("预览").tag(false)
                    Text("源码").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .disabled(busy || editor.editMode)
                .help(editor.editMode ? "退出编辑模式后可切换预览和源码" : "切换预览或源码")
                Button { setEditMode(!editor.editMode) } label: {
                    Label(editor.editMode ? "退出编辑" : "编辑模式",
                          systemImage: editor.editMode ? "checkmark" : "pencil.line")
                }
                .buttonStyle(WorkspaceToolStyle(isSelected: editor.editMode))
                .fixedSize()
                .disabled(busy)
                .accessibilityAddTraits(editor.editMode ? .isSelected : [])
                .accessibilityLabel(editor.editMode ? "退出编辑模式" : "编辑模式")
                .help(editor.editMode ? "恢复原来的预览或源码显示" : "并排显示笔记预览和源码")
                Divider().frame(height: 15)
            }
            workspaceTools
                .disabled(busy)
                .padding(.trailing, 10)
        }
        .controlSize(.small)
        .frame(height: 44)
        .background(.bar)
    }

    private func tabStrip(availableWidth: CGFloat) -> some View {
        let documents = editor.documents
        let tabWidth = min(180, max(110, floor((availableWidth + 1) / CGFloat(max(1, documents.count))) - 1))
        let stride = tabWidth + 1
        let contentWidth = stride * CGFloat(documents.count) - 1
        let overflows = contentWidth > availableWidth + 0.5
        let viewport = max(1, availableWidth - (overflows ? 44 : 0))
        let offset = max(0, min(tabStripOffset, contentWidth - viewport))
        return ScrollViewReader { scroll in
            HStack(spacing: 0) {
                if overflows {
                    tabArrow("向左滚动标签", symbol: "chevron.left", enabled: offset > 1) {
                        let index = max(0, Int(ceil(offset / stride)) - 1)
                        if documents.indices.contains(index) { scroll.scrollTo(documents[index].id, anchor: .leading) }
                    }
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 1) {
                        ForEach(documents) { document in
                            tab(document)
                                .frame(width: tabWidth)
                                .id(document.id)
                        }
                    }
                    .background { TabScrollObserver { tabStripOffset = $0 } }
                }
                .clipped()
                if overflows {
                    tabArrow("向右滚动标签", symbol: "chevron.right", enabled: offset + viewport < contentWidth - 1) {
                        let index = min(documents.count - 1, Int(floor((offset + viewport + 1) / stride)))
                        if documents.indices.contains(index) { scroll.scrollTo(documents[index].id, anchor: .trailing) }
                    }
                }
            }
            .onChange(of: editor.document?.id, initial: true) { _, id in
                if let id { scroll.scrollTo(id) }
            }
            .onChange(of: viewport) { _, _ in
                if let id = editor.document?.id { scroll.scrollTo(id) }
            }
        }
    }

    private func tabArrow(_ title: String, symbol: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .medium))
                .frame(width: 22, height: 34)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(enabled ? Color.primary : Color.secondary.opacity(0.45))
        .accessibilityLabel(title)
        .help(title)
        .disabled(!enabled)
    }

    private var workspaceTools: some View {
        HStack(spacing: 5) {
            Button { runTool(.extensions) } label: {
                Label("扩展市场", systemImage: "puzzlepiece.extension")
                    .labelStyle(.iconOnly)
            }
            .buttonStyle(WorkspaceToolStyle(isSelected: editor.extensionManagerVisible))
            .accessibilityAddTraits(editor.extensionManagerVisible ? .isSelected : [])
            .help(editor.extensionManagerVisible ? "显示扩展市场窗口" : "打开 Yank Note 扩展市场")

            Menu {
                Button("笔记设置…", systemImage: "gearshape") { runTool(.settings) }
                Button("重载笔记编辑器", systemImage: "arrow.clockwise") { runTool(.reload) }
            } label: {
                Label("笔记设置", systemImage: "gearshape")
                    .labelStyle(.iconOnly)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .help("笔记设置与重载")
        }
        .fixedSize()
    }

    private struct WorkspaceToolStyle: ButtonStyle {
        @Environment(\.isEnabled) private var isEnabled
        var isSelected = false

        func makeBody(configuration: Configuration) -> some View {
            let highlighted = isSelected || configuration.isPressed
            configuration.label
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(isSelected ? Color.accentColor : Color.primary)
                .padding(.horizontal, 7)
                .frame(minHeight: 25)
                .background(highlighted ? Color.accentColor.opacity(0.13) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 6))
                .contentShape(RoundedRectangle(cornerRadius: 6))
                .opacity(isEnabled ? 1 : 0.45)
        }
    }

    private func tab(_ document: NotesContentController.Document) -> some View {
        let active = editor.document?.file == document.file
        return HStack(spacing: 6) {
            Button { openFile(document.file) } label: {
                HStack(spacing: 5) {
                    Image(systemName: "doc.text")
                    Text(document.file.lastPathComponent)
                        .lineLimit(1).truncationMode(.tail)
                }
                    .font(.system(size: 14, weight: active ? .medium : .regular))
                    .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("切换标签 \(document.file.lastPathComponent)")
            Button { closeTab(document.file) } label: {
                Image(systemName: "xmark").font(.system(size: 11, weight: .medium))
                    .frame(width: 26, height: 34).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭标签 \(document.file.lastPathComponent)")
        }
        .disabled(busy)
        .padding(.leading, 12).padding(.trailing, 5)
        .frame(height: 38)
        .background(active ? Color(nsColor: .controlBackgroundColor) : Color.primary.opacity(0.035))
        .overlay(alignment: .bottom) { if active { Color.accentColor.frame(height: 2) } }
        .help(document.file.path)
    }

    private func openFile(_ file: URL) {
        guard !busy else { return }
        pendingFile = file
        Task {
            defer { pendingFile = nil }
            do {
                if let root = library.workspace { _ = try WorkspaceFiles.relative(file, in: root) }
                try await launcher.open(file)
            }
            catch { library.error = error.localizedDescription }
        }
    }

    private func openPlugin(_ plugin: NotesPlugin) {
        activePluginIDs[plugin.slot] = plugin.id
        if let panel = openedPlugins[plugin.id] {
            panel.controller.editorContextDidChange()
        } else {
            loadPlugin(plugin, controller: NotesPluginPanelController(), files: NotesPluginFiles(pluginID: plugin.id))
        }
    }

    private func hidePlugin(_ id: String) {
        guard let slot = openedPlugins[id]?.plugin.slot, activePluginIDs[slot] == id else { return }
        activePluginIDs.removeValue(forKey: slot)
    }

    private func stopPlugin(_ id: String) {
        hidePlugin(id)
        if let panel = openedPlugins.removeValue(forKey: id) {
            editor.invalidateScriptSelection(owner: panel.selectionOwner)
            panel.controller.stop()
        }
    }

    private func notifyVisiblePlugins() {
        guard pluginPageVisible else { return }
        for id in activePluginIDs.values {
            openedPlugins[id]?.controller.editorContextDidChange()
        }
    }

    private func refreshPlugins() {
        pluginCatalog.refresh()
        reconcilePlugins()
    }

    private func reconcilePlugins() {
        let selected = NotesPluginSlot.allCases.compactMap { activePluginIDs[$0] }
        let available = Dictionary(uniqueKeysWithValues: pluginCatalog.plugins.map { ($0.id, $0) })
        for (id, panel) in Array(openedPlugins) where panel.plugin != available[id] {
            stopPlugin(id)
        }
        for id in selected {
            guard let plugin = available[id], activePluginIDs[plugin.slot] == nil else { continue }
            openPlugin(plugin)
        }
    }

    private func reloadPlugin(_ id: String) {
        let oldController = openedPlugins[id]?.controller
        refreshPlugins()
        if let panel = openedPlugins[id], panel.controller === oldController {
            loadPlugin(panel.plugin, controller: panel.controller, files: panel.files)
        }
    }

    private func loadPlugin(_ plugin: NotesPlugin, controller: NotesPluginPanelController, files: NotesPluginFiles) {
        guard !controller.handlingRequest else { return }
        let id = plugin.id
        if let oldPanel = openedPlugins[id] {
            editor.invalidateScriptSelection(owner: oldPanel.selectionOwner)
        }
        let owner = UUID()
        openedPlugins[id] = OpenedPlugin(plugin: plugin, controller: controller, files: files, selectionOwner: owner)
        controller.load(plugin) { request in
            try await performPluginRequest(request, from: id, owner: owner, files: files)
        }
    }

    private func canUsePlugin(_ id: String, owner: UUID) -> Bool {
        guard pluginPageVisible, let panel = openedPlugins[id], panel.selectionOwner == owner else { return false }
        return activePluginIDs[panel.plugin.slot] == id
    }

    private func choosePluginDirectory() {
        let panel = NSOpenPanel()
        panel.title = "添加笔记插件"
        panel.prompt = "添加"
        panel.message = "选择包含 manifest.json 的插件目录。"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = false
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try pluginCatalog.importDirectory(url)
            reconcilePlugins()
        } catch {
            pluginError = error.localizedDescription
        }
    }

    private func revealPluginsDirectory() {
        do {
            let directory = pluginCatalog.userDirectory
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            NSWorkspace.shared.open(directory)
        } catch {
            pluginError = error.localizedDescription
        }
    }

    private func performPluginRequest(_ request: NotesPluginRequest, from id: String, owner: UUID,
                                      files: NotesPluginFiles) async throws -> [String: Any] {
        guard canUsePlugin(id, owner: owner) else {
            if case .getActiveDocument = request { return ["document": NSNull()] }
            throw NotesPluginPanelError("请先打开插件侧栏。")
        }
        switch request {
        case .getHostInfo:
            return [:]
        case .getSettings:
            return ["directory": files.directory.map { $0.path as Any } ?? NSNull()]
        case .chooseDirectory:
            let directory = try await files.chooseDirectory()
            return ["directory": directory.map { $0.path as Any } ?? NSNull()]
        case .createNote(let title, let markdown):
            let file = try await files.createNote(title: title, markdown: markdown, library: library)
            var result = ["name": file.lastPathComponent]
            guard !busy, canUsePlugin(id, owner: owner) else {
                result["warning"] = "文件已创建，可以从分类树打开。"
                return result
            }
            pendingFile = file
            defer { pendingFile = nil }
            do {
                try await launcher.open(file)
                if editor.document?.file == file, !editor.editMode {
                    try await editor.showSource(true)
                }
            } catch {
                result["warning"] = "文件已创建。打开或切换到源码时遇到问题：\(error.localizedDescription)"
            }
            return result
        case .getSelection(let scope):
            guard !busy else { throw NotesPluginPanelError("请等当前笔记切换完成后再读取编辑范围。") }
            let selection = try await editor.captureScriptSelection(scope: scope, owner: owner)
            guard canUsePlugin(id, owner: owner) else {
                editor.invalidateScriptSelection(owner: owner)
                throw NotesPluginPanelError("请先打开插件侧栏。")
            }
            var result: [String: Any] = ["text": selection.text, "token": selection.token,
                "documentID": Self.pluginDocumentID(selection.file), "selectionRevision": selection.revision,
                "scope": scope.rawValue]
            result["position"] = selection.position
            return result
        case .replaceSelection(let token, let text):
            guard !busy else { throw NotesPluginPanelError("请等当前笔记切换完成后再编辑。") }
            try await editor.replaceScriptSelection(token: token, text: text, owner: owner)
            return ["applied": true]
        case .getActiveDocument:
            return try await activeDocumentForPlugin(id, owner: owner)
        }
    }

    private func activeDocumentForPlugin(_ id: String, owner: UUID) async throws -> [String: Any] {
        let empty = ["document": NSNull()]
        guard !busy, let snapshot = try await editor.activeMarkdownSnapshot(),
              !busy, canUsePlugin(id, owner: owner) else { return empty }
        var document: [String: Any] = [
            "id": Self.pluginDocumentID(snapshot.file),
            "title": snapshot.file.lastPathComponent,
            "text": snapshot.text,
            "editableSelection": snapshot.editableSelection,
            "canEditDocument": snapshot.canEditDocument,
            "canEditCursor": snapshot.canEditCursor
        ]
        document["selection"] = snapshot.selection
        document["selectionSource"] = snapshot.selectionSource
        document["previewUnmapped"] = snapshot.previewUnmapped
        document["selectionRevision"] = snapshot.selectionRevision
        document["documentRevision"] = snapshot.documentRevision
        document["cursorRevision"] = snapshot.cursorRevision
        document["cursor"] = snapshot.cursor
        return ["document": document]
    }

    private static func pluginDocumentID(_ file: URL) -> String {
        SHA256.hash(data: Data(file.path.utf8)).description
    }

    private func closeTab(_ file: URL) {
        guard !busy else { return }
        changingDocument = true
        Task {
            defer { changingDocument = false }
            do { try await editor.close(file) }
            catch { /* Yank Note retains the document and displays its save prompt. */ }
        }
    }

    private func setSource(_ source: Bool) {
        guard !busy, !editor.editMode else { return }
        changingDocument = true
        Task {
            defer { changingDocument = false }
            do { try await editor.showSource(source) }
            catch { library.error = error.localizedDescription }
        }
    }

    private func setEditMode(_ enabled: Bool) {
        guard !busy, editor.document?.isMarkdown == true else { return }
        changingDocument = true
        Task {
            defer { changingDocument = false }
            do { try await editor.setEditMode(enabled) }
            catch { library.error = error.localizedDescription }
        }
    }

    private func runTool(_ tool: WorkspaceTool) {
        guard !busy else { return }
        pendingTool = tool
        Task {
            defer { pendingTool = nil }
            do {
                switch tool {
                case .extensions: try await editor.openExtensions()
                case .settings: try await editor.openSettings()
                case .reload: try await editor.reloadEditor()
                }
            } catch {
                library.error = error.localizedDescription
            }
        }
    }

    private func chooseItems(_ category: UUID?, directories: Bool) {
        guard library.isLoaded, !importing else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = !directories
        panel.canChooseDirectories = directories
        panel.treatsFilePackagesAsDirectories = false
        panel.allowsMultipleSelection = true
        panel.prompt = directories ? "添加文件夹" : "添加文件"
        guard panel.runModal() == .OK else { return }

        importing = true
        importFeedback = nil
        Task { await submitImport(panel.urls, to: category) }
    }

    private func manageWorkspace(_ action: WorkspaceAction) {
        guard !busy, !importing else { return }
        var directory = library.workspace
        if action == .open || action == .migrate {
            let panel = NSOpenPanel()
            panel.title = action == .open ? "创建或打开工作目录" : "复制旧库到工作目录"
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            guard panel.runModal() == .OK, let selected = panel.url else { return }
            directory = selected
        } else if action == .legacy {
            directory = nil
        }
        changingDocument = true
        Task {
            defer { changingDocument = false }
            do {
                for document in editor.documents.reversed() { try await editor.close(document.file) }
                selectedCategory = nil
                importFeedback = nil
                if action == .migrate, let directory { await library.migrateLegacy(to: directory) }
                else { await library.openWorkspace(directory) }
                notifyVisiblePlugins()
            } catch { library.error = error.localizedDescription }
        }
    }

    private func manageFile(_ action: WorkspaceFileAction) {
        guard !busy, !importing else { return }
        let alert = NSAlert()
        let field = NSTextField(string: "")
        field.frame = NSRect(x: 0, y: 0, width: 280, height: 24)
        switch action {
        case .create:
            alert.messageText = "新建笔记"
            field.stringValue = "未命名"
        case .rename(let file):
            alert.messageText = "改名"
            field.stringValue = file.fileURL.deletingPathExtension().lastPathComponent
        case .trash(let file):
            alert.messageText = "删除库内文件「\(file.name)」？"
            alert.informativeText = "文件将移到废纸篓。"
        }
        if case .trash = action {
            alert.alertStyle = .warning
            alert.addButton(withTitle: "取消")
            alert.addButton(withTitle: "移到废纸篓").keyEquivalent = ""
        } else {
            alert.addButton(withTitle: "确认")
            alert.addButton(withTitle: "取消")
            alert.accessoryView = field
            alert.window.initialFirstResponder = field
        }
        let response = alert.runModal()
        changingDocument = true
        Task {
            defer { changingDocument = false }
            do {
                switch action {
                case .create:
                    guard response == .alertFirstButtonReturn else { return }
                    if let file = await library.createNote(named: field.stringValue, category: selectedCategory) {
                        try await editor.open(file)
                    }
                case .rename(let file):
                    guard response == .alertFirstButtonReturn else { return }
                    let wasOpen = editor.documents.contains { $0.file == file.fileURL }
                    try await editor.close(file.fileURL)
                    let renamed = await library.rename(file.id, to: field.stringValue)
                    if wasOpen { try await editor.open(renamed ?? file.fileURL) }
                case .trash(let file):
                    guard response == .alertSecondButtonReturn else { return }
                    try await editor.close(file.fileURL)
                    await library.trash(file.id)
                }
            } catch { library.error = error.localizedDescription }
            notifyVisiblePlugins()
        }
    }

    private func receiveFiles(_ urls: [URL], _ target: UUID?) -> Bool {
        guard isVisible, library.isLoaded, !importing, !urls.isEmpty else { return false }
        importing = true
        importFeedback = nil
        Task { await submitImport(urls, to: target) }
        return true
    }

    private func submitImport(_ urls: [URL], to target: UUID?) async {
        defer { importing = false }
        guard !urls.isEmpty else {
            library.error = "无法读取拖入项目的路径。"
            return
        }
        guard let result = await library.importEntries(urls, to: target) else { return }
        if library.workspace != nil, urls.count == 1, result.duplicates == 1 {
            openFile(urls[0].resolvingSymlinksInPath().standardizedFileURL)
        }
        let skipped = result.skipped
        var parts: [String] = []
        if result.addedFiles > 0 { parts.append("新增 \(result.addedFiles) 个文件") }
        if result.createdCategories > 0 { parts.append("新增 \(result.createdCategories) 个分类") }
        if result.duplicates > 0 { parts.append("\(result.duplicates) 个文件已登记") }
        if skipped > 0 { parts.append("跳过 \(skipped) 项") }
        importFeedback = NotesImportFeedback(target: target, result: result,
            message: parts.isEmpty ? "没有新增入口" : parts.joined(separator: "，"))
    }
}

private struct TabScrollObserver: NSViewRepresentable {
    let onScroll: (CGFloat) -> Void

    func makeNSView(context: Context) -> OffsetView { OffsetView() }

    func updateNSView(_ view: OffsetView, context: Context) { view.onScroll = onScroll }

    final class OffsetView: NSView {
        var onScroll: ((CGFloat) -> Void)?
        private var observation: NSObjectProtocol?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let observation { NotificationCenter.default.removeObserver(observation) }
            observation = nil
            guard window != nil, let clip = enclosingScrollView?.contentView else { return }
            clip.postsBoundsChangedNotifications = true
            observation = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification,
                                                                  object: clip, queue: .main) { [weak self, weak clip] _ in
                guard let clip else { return }
                self?.onScroll?(clip.bounds.minX)
            }
            DispatchQueue.main.async { [weak self, weak clip] in
                guard let clip else { return }
                self?.onScroll?(clip.bounds.minX)
            }
        }

        deinit {
            if let observation { NotificationCenter.default.removeObserver(observation) }
        }
    }
}
