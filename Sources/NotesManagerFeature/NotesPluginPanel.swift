import AppKit
import NotesContentFeature
import SwiftUI
import WebKit

enum NotesPluginRequest {
    case getHostInfo
    case getSettings
    case chooseDirectory
    case createNote(title: String, markdown: String?)
    case getSelection(scope: NotesContentController.PluginEditScope)
    case replaceSelection(token: String, text: String)
    case getActiveDocument

    init(_ body: Any) throws {
        guard let message = body as? [String: Any], let method = message["method"] as? String else {
            throw NotesPluginPanelError("插件请求格式无效。")
        }
        let params = message["params"] as? [String: Any] ?? [:]
        switch method {
        case "getHostInfo": self = .getHostInfo
        case "getSettings": self = .getSettings
        case "chooseDirectory": self = .chooseDirectory
        case "getSelection":
            if let value = params["scope"] {
                guard let raw = value as? String, let scope = NotesContentController.PluginEditScope(rawValue: raw),
                      scope != .script else { throw NotesPluginPanelError("插件请求的编辑范围无效。") }
                self = .getSelection(scope: scope)
            } else {
                self = .getSelection(scope: params["requireNonempty"] as? Bool == true ? .selection : .script)
            }
        case "getActiveDocument": self = .getActiveDocument
        case "createNote":
            guard let title = params["title"] as? String else {
                throw NotesPluginPanelError("请输入文件名。")
            }
            if let markdown = params["markdown"], !(markdown is String || markdown is NSNull) {
                throw NotesPluginPanelError("笔记正文必须是 Markdown 文本。")
            }
            self = .createNote(title: title, markdown: params["markdown"] as? String)
        case "replaceSelection":
            guard let token = params["token"] as? String, let text = params["text"] as? String else {
                throw NotesPluginPanelError("插件需要传入选区标识和替换文本。")
            }
            self = .replaceSelection(token: token, text: text)
        default:
            throw NotesPluginPanelError("宿主不支持此插件操作。")
        }
    }

    var permission: NotesPluginPermission? {
        switch self {
        case .getHostInfo: nil
        case .getSettings, .chooseDirectory, .createNote: .createNote
        case .getSelection: .readSelection
        case .replaceSelection: .replaceSelection
        case .getActiveDocument: .readActiveDocument
        }
    }
}

struct NotesPluginPanelError: LocalizedError {
    let message: String

    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

@MainActor
struct NotesPluginIcon: View {
    @Environment(\.colorScheme) private var colorScheme
    let plugin: NotesPlugin
    let size: CGFloat

    private var asset: NSImage? {
        if colorScheme == .dark, let url = plugin.darkIconURL,
           let image = NSImage(contentsOf: url), image.isValid {
            return image
        }
        if let url = plugin.iconURL, let image = NSImage(contentsOf: url), image.isValid {
            return image
        }
        return nil
    }

    var body: some View {
        if let asset {
            Image(nsImage: asset)
                .renderingMode(.original)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            Image(systemName: plugin.icon)
        }
    }
}

@MainActor
struct NotesPluginPanel: View {
    let plugin: NotesPlugin
    @ObservedObject var controller: NotesPluginPanelController
    let onClose: () -> Void
    let onReload: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Label {
                    Text(plugin.name)
                } icon: {
                    NotesPluginIcon(plugin: plugin, size: 16)
                }
                .font(.system(size: 12, weight: .semibold))
                .lineLimit(1)
                Spacer(minLength: 0)
                Button("重载插件", systemImage: "arrow.clockwise", action: onReload)
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .help("重载插件")
                    .disabled(controller.handlingRequest)
                Button("在访达中显示插件目录", systemImage: "folder") {
                    NSWorkspace.shared.activateFileViewerSelecting([plugin.directory])
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .help("在访达中显示插件目录")
                Button("收起插件侧栏", systemImage: "xmark", action: onClose)
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .help("收起插件侧栏")
            }
            .controlSize(.small)
            .padding(.horizontal, 11)
            .frame(height: 36)
            .background(.bar)
            Divider()

            ZStack {
                if let view = controller.webView {
                    NotesPluginWebView(webView: view).id(ObjectIdentifier(view))
                }
                if let error = controller.loadError {
                    VStack(alignment: .leading, spacing: 7) {
                        Label("插件加载失败", systemImage: "exclamationmark.circle")
                            .font(.subheadline.weight(.semibold))
                        Text(error)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                        Button("重试", action: onReload)
                            .controlSize(.small)
                            .disabled(controller.handlingRequest)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(.background)
                } else if controller.isLoading {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .alert("无法保存插件文件", isPresented: Binding(
            get: { controller.downloadError != nil },
            set: { if !$0 { controller.downloadError = nil } }
        )) {
            Button("好", role: .cancel) {}
        } message: {
            Text(controller.downloadError ?? "")
        }
    }
}

@MainActor
final class NotesPluginPanelController: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private static let messageName = "notesPlugin"

    @Published private(set) var webView: WKWebView?
    @Published private(set) var loadError: String?
    @Published private(set) var isLoading = false
    @Published private(set) var handlingRequest = false
    @Published var downloadError: String?

    private var plugin: NotesPlugin?
    private var entryURL: URL?
    private let serviceDataDirectory: URL?
    private var service: NotesPluginService?
    private var loadTask: Task<Void, Never>?
    private var dataStore = WKWebsiteDataStore.nonPersistent()
    private var perform: ((NotesPluginRequest) async throws -> [String: Any])?
    private var selectionToken: String?
    private var downloads: [ObjectIdentifier: PluginDownload] = [:]

    init(serviceDataDirectory: URL? = nil) {
        self.serviceDataDirectory = serviceDataDirectory
        super.init()
    }

    func load(_ plugin: NotesPlugin, perform: @escaping (NotesPluginRequest) async throws -> [String: Any]) {
        guard !handlingRequest else { return }
        if self.plugin?.id != plugin.id || self.plugin?.directory != plugin.directory ||
            self.plugin?.service != plugin.service {
            service?.stop()
            service = nil
            dataStore = WKWebsiteDataStore.nonPersistent()
        }
        closePage()
        self.plugin = plugin
        self.perform = perform
        loadError = nil
        isLoading = true

        if plugin.service != nil {
            let activeService = service ?? NotesPluginService(dataDirectory: serviceDataDirectory)
            service = activeService
            loadTask = Task { [weak self] in
                do {
                    let origin = try await activeService.start(for: plugin)
                    try Task.checkCancellation()
                    guard let entry = URL(string: plugin.entry, relativeTo: origin)?.absoluteURL,
                          Self.isLoopbackOrigin(origin), Self.sameOrigin(origin, entry) else {
                        throw NotesPluginPanelError("插件服务返回的页面地址无效。")
                    }
                    self?.open(entry)
                } catch is CancellationError {
                    return
                } catch {
                    guard !Task.isCancelled else { return }
                    self?.showFailure(error)
                }
            }
        } else if let url = plugin.localEntryURL {
            open(url, readAccess: plugin.directory)
        } else {
            showFailure(NotesPluginPanelError("找不到插件入口。"))
        }
    }

    func stop() {
        closePage()
        service?.stop()
        service = nil
        plugin = nil
        perform = nil
        loadError = nil
        isLoading = false
        handlingRequest = false
    }

    func editorContextDidChange() {
        guard !isLoading, plugin?.permissions.contains(.readActiveDocument) == true else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('pmaster-note-context-change'));")
    }

    private func closePage() {
        loadTask?.cancel()
        loadTask = nil
        for id in Array(downloads.keys) { cancelDownload(id) }
        downloadError = nil
        if let view = webView {
            view.stopLoading()
            view.navigationDelegate = nil
            view.uiDelegate = nil
            view.configuration.userContentController.removeScriptMessageHandler(forName: Self.messageName, contentWorld: .page)
        }
        webView = nil
        entryURL = nil
        selectionToken = nil
    }

    private func open(_ entry: URL, readAccess: URL? = nil) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = dataStore
        configuration.userContentController.addScriptMessageHandler(
            NotesPluginReplyRelay(target: self), contentWorld: .page, name: Self.messageName)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        #if DEBUG
        view.isInspectable = true
        #endif
        entryURL = entry
        webView = view
        if let readAccess {
            view.loadFileURL(entry, allowingReadAccessTo: readAccess)
        } else {
            view.load(URLRequest(url: entry, cachePolicy: .reloadIgnoringLocalCacheData))
        }
    }

    fileprivate func receive(_ message: WKScriptMessage, reply: @escaping (Any?, String?) -> Void) {
        guard let sender = message.webView, sender === webView, message.frameInfo.isMainFrame,
              isEntry(message.frameInfo.request.url), let plugin, let perform else {
            reply(nil, "插件页面已关闭或已重载。")
            return
        }
        do {
            let request = try NotesPluginRequest(message.body)
            if case .getHostInfo = request {
                reply([
                    "id": plugin.id, "name": plugin.name, "apiVersion": 1,
                    "permissions": plugin.permissions.map(\.rawValue).sorted(),
                ], nil)
                return
            }
            if let permission = request.permission, !plugin.permissions.contains(permission) {
                throw NotesPluginPanelError("插件未声明接口权限 \(permission.rawValue)。")
            }
            guard !handlingRequest else {
                throw NotesPluginPanelError("请等上一个插件操作完成。")
            }
            if case .replaceSelection(let token, _) = request {
                guard token == selectionToken else { throw NotesPluginPanelError("请重新获取当前选区。") }
                selectionToken = nil
            }
            handlingRequest = true
            Task { @MainActor in
                defer { if self.webView === sender { self.handlingRequest = false } }
                do {
                    let response = try await perform(request)
                    if case .getSelection = request, self.webView === sender {
                        self.selectionToken = response["token"] as? String
                    }
                    reply(response, nil)
                } catch {
                    reply(nil, error.localizedDescription)
                }
            }
        } catch {
            reply(nil, error.localizedDescription)
        }
    }

    private static func isLoopbackOrigin(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil &&
            url.user == nil && url.password == nil
    }

    private static func sameOrigin(_ left: URL, _ right: URL) -> Bool {
        left.scheme == right.scheme && left.host == right.host && left.port == right.port &&
            right.user == nil && right.password == nil
    }

    private func isEntry(_ url: URL?) -> Bool {
        guard let url, let entry = entryURL else { return false }
        if entry.isFileURL {
            return url.isFileURL && url.standardizedFileURL.path == entry.standardizedFileURL.path
        }
        return Self.sameOrigin(entry, url) && url.path == entry.path && url.query == entry.query
    }

    private func isLocalDownload(_ url: URL?) -> Bool {
        guard let url, let entry = entryURL else { return false }
        if url.scheme == "blob" {
            let origin = String(url.absoluteString.dropFirst("blob:".count))
            if entry.isFileURL {
                return origin.hasPrefix("null/") || origin.hasPrefix("file:///")
            }
            return URL(string: origin).map { Self.sameOrigin(entry, $0) } ?? false
        }
        if entry.isFileURL {
            guard url.isFileURL, let directory = plugin?.directory else { return false }
            return url.resolvingSymlinksInPath().standardizedFileURL.pathComponents.starts(with: directory.pathComponents)
        }
        return Self.sameOrigin(entry, url)
    }

    private func canDownload(_ action: WKNavigationAction) -> Bool {
        action.shouldPerformDownload && action.sourceFrame.isMainFrame &&
            isEntry(action.sourceFrame.request.url) && isLocalDownload(action.request.url)
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard view === webView else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload {
            decisionHandler(canDownload(action) ? .download : .cancel)
        } else {
            decisionHandler(action.targetFrame?.isMainFrame == true && isEntry(action.request.url) ? .allow : .cancel)
        }
    }

    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        guard view === webView, canDownload(navigationAction) else {
            download.cancel(nil)
            return
        }
        downloads[ObjectIdentifier(download)] = PluginDownload(download: download)
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let id = ObjectIdentifier(download)
        guard let transfer = downloads[id], let view = webView, download.webView === view,
              let window = view.window, window.attachedSheet == nil,
              response.url == nil || isLocalDownload(response.url) else {
            downloads.removeValue(forKey: id)
            completionHandler(nil)
            return
        }
        let panel = NSSavePanel()
        panel.title = "保存插件文件"
        panel.nameFieldStringValue = PluginDownload.safeFilename(suggestedFilename)
        panel.canCreateDirectories = true
        transfer.savePanel = panel
        transfer.destinationDecision = completionHandler
        panel.beginSheetModal(for: window) { [weak self, weak view] result in
            transfer.savePanel = nil
            guard let self else { transfer.decideDestination(nil); return }
            guard self.downloads[id] === transfer, let view, self.webView === view,
                  view.window === window, result == .OK, let destination = panel.url else {
                if self.downloads[id] === transfer { self.cancelDownload(id) }
                return
            }
            do {
                let staged = try transfer.prepare(for: destination)
                transfer.decideDestination(staged)
            } catch {
                self.downloadError = error.localizedDescription
                self.cancelDownload(id)
            }
        }
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(download.webView === webView && downloads[ObjectIdentifier(download)] != nil &&
                        isLocalDownload(request.url) ? .allow : .cancel)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let transfer = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        defer { transfer.cleanUp() }
        guard download.webView === webView else { return }
        do {
            try transfer.install()
        } catch {
            downloadError = error.localizedDescription
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let transfer = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        transfer.decideDestination(nil)
        transfer.savePanel?.cancel(nil)
        transfer.cleanUp()
        if download.webView === webView {
            downloadError = error.localizedDescription
        }
    }

    private func cancelDownload(_ id: ObjectIdentifier) {
        guard let transfer = downloads.removeValue(forKey: id) else { return }
        transfer.decideDestination(nil)
        transfer.savePanel?.cancel(nil)
        transfer.download.cancel { _ in transfer.cleanUp() }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        if view === webView { isLoading = false }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if view === webView { showFailure(error) }
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if view === webView { showFailure(error) }
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        if view === webView {
            for id in Array(downloads.keys) { cancelDownload(id) }
            showFailure(NotesPluginPanelError("插件页面已停止。请重载。"))
        }
    }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard view === webView, frame.isMainFrame, isEntry(frame.request.url) else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        let complete: (NSApplication.ModalResponse) -> Void = { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
        if let window = view.window { panel.beginSheetModal(for: window, completionHandler: complete) }
        else { panel.begin(completionHandler: complete) }
    }

    private func showFailure(_ error: Error) {
        isLoading = false
        loadError = error.localizedDescription
    }
}

@MainActor
private final class PluginDownload {
    private struct FileStamp: Equatable {
        let device: NSNumber?
        let inode: NSNumber?
        let size: NSNumber?
        let modified: Date?

        static func read(_ url: URL) throws -> FileStamp? {
            let attributes: [FileAttributeKey: Any]
            do {
                attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
                [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(error.code) {
                return nil
            }
            guard attributes[.type] as? FileAttributeType == .typeRegular else {
                throw NotesPluginPanelError("请选择普通文件作为保存位置。")
            }
            return FileStamp(device: attributes[.systemNumber] as? NSNumber, inode: attributes[.systemFileNumber] as? NSNumber,
                             size: attributes[.size] as? NSNumber, modified: attributes[.modificationDate] as? Date)
        }
    }

    let download: WKDownload
    var savePanel: NSSavePanel?
    var destinationDecision: ((URL?) -> Void)?
    private var destination: URL?
    private var original: FileStamp?
    private var stagingDirectory: URL?
    private var staged: URL? { stagingDirectory?.appendingPathComponent("download") }

    init(download: WKDownload) { self.download = download }

    func prepare(for destination: URL) throws -> URL {
        self.destination = destination
        original = try FileStamp.read(destination)
        let directory = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                                    appropriateFor: destination, create: true)
        stagingDirectory = directory
        return directory.appendingPathComponent("download")
    }

    func install() throws {
        guard let destination, let staged else { throw NotesPluginPanelError("保存位置已失效。") }
        guard try FileStamp.read(destination) == original else {
            throw NotesPluginPanelError("所选文件在下载期间已变化，请重试并选择保存位置。")
        }
        if original == nil {
            try FileManager.default.moveItem(at: staged, to: destination)
        } else {
            _ = try FileManager.default.replaceItemAt(destination, withItemAt: staged)
        }
    }

    func decideDestination(_ url: URL?) {
        let decide = destinationDecision
        destinationDecision = nil
        decide?(url)
    }

    func cleanUp() {
        if let stagingDirectory { try? FileManager.default.removeItem(at: stagingDirectory) }
        stagingDirectory = nil
    }

    static func safeFilename(_ suggestion: String) -> String {
        let leaf = suggestion.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let unsafe = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: ":"))
        let name = leaf.components(separatedBy: unsafe).joined(separator: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty || name == "." || name == ".." || name.utf8.count > 240 ? "插件文件" : name
    }
}

@MainActor
private final class NotesPluginReplyRelay: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: NotesPluginPanelController?

    init(target: NotesPluginPanelController) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let target else {
            replyHandler(nil, "插件侧栏已关闭。")
            return
        }
        target.receive(message, reply: replyHandler)
    }
}

private struct NotesPluginWebView: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
