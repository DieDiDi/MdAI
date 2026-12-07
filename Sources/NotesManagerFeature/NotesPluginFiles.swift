import AppKit
import Foundation

@MainActor
final class NotesPluginFiles {
    private let directoryKey: String
    private let defaults: UserDefaults
    private var choosingDirectory = false

    init(pluginID: String = "notes-scripts", defaults: UserDefaults = .standard) {
        self.defaults = defaults
        directoryKey = pluginID == "notes-scripts"
            ? "notesScripts.workingDirectory"
            : "notes.plugin.\(pluginID).workingDirectory"
    }

    var directory: URL? {
        if let workspace = NotesLibrary.shared.workspace { return workspace }
        return defaults.string(forKey: directoryKey).map { URL(fileURLWithPath: $0, isDirectory: true) }
    }

    func chooseDirectory() async throws -> URL? {
        if let workspace = NotesLibrary.shared.workspace { return workspace }
        guard !choosingDirectory else { throw NotesPluginFileError("工作目录选择窗口已打开。") }
        choosingDirectory = true
        defer { choosingDirectory = false }

        let panel = NSOpenPanel()
        panel.title = "选择笔记工作目录"
        panel.prompt = "选择"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.directoryURL = directory

        let response: NSApplication.ModalResponse = await withCheckedContinuation { continuation in
            if let window = NSApp.keyWindow {
                panel.beginSheetModal(for: window) { continuation.resume(returning: $0) }
            } else {
                panel.begin { continuation.resume(returning: $0) }
            }
        }
        guard response == .OK, let selection = panel.url else { return directory }

        let selected = selection.resolvingSymlinksInPath().standardizedFileURL
        defaults.set(selected.path, forKey: directoryKey)
        return selected
    }

    func createNote(title: String, markdown: String? = nil, library: NotesLibrary) async throws -> URL {
        guard let directory else { throw NotesPluginFileError("请先选择笔记工作目录。") }
        let name = try Self.noteName(from: title)
        if !library.isLoaded { await library.load() }
        guard library.isLoaded else { throw NotesPluginFileError("笔记分类还未加载，请稍后重试。") }

        let file = try await Task.detached(priority: .userInitiated) {
            let folder = directory.resolvingSymlinksInPath().standardizedFileURL
            let target = folder.appendingPathComponent(name + ".md", isDirectory: false)
            let body = Data((markdown ?? "# \(name)\n\n").utf8)
            do {
                try body.write(to: target, options: .withoutOverwriting)
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileWriteFileExistsError {
                throw NotesPluginFileError("工作目录中已有「\(target.lastPathComponent)」，请换个标题。")
            } catch {
                throw NotesPluginFileError("无法在工作目录创建笔记。\(error.localizedDescription)")
            }
            return target
        }.value

        guard await library.registerCreatedNote(file) else {
            throw NotesPluginFileError("文件已保存到 \(file.path)，但未能添加到笔记分类。请从分类树根层重新添加该文件。")
        }
        return file
    }

    private static func noteName(from title: String) throws -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let withoutExtension = trimmed.lowercased().hasSuffix(".md") ? String(trimmed.dropLast(3)) : trimmed
        let name = withoutExtension.trimmingCharacters(in: .whitespacesAndNewlines)
        let forbidden = CharacterSet(charactersIn: "/\\:").union(.controlCharacters).union(.newlines)
        guard !name.isEmpty, name != ".", name != "..", name.rangeOfCharacter(from: forbidden) == nil else {
            throw NotesPluginFileError("请输入有效的笔记标题，标题不能包含路径分隔符或换行。")
        }
        return name
    }
}

private struct NotesPluginFileError: LocalizedError {
    let message: String

    init(_ message: String) { self.message = message }

    var errorDescription: String? { message }
}
