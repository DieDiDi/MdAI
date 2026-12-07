import Foundation
import JavaScriptCore

/// Tracks source-to-copy mappings for a single import, including files selected alongside a note.
final class WorkspaceAttachments {
    private let root: URL
    var copies: [String: URL] = [:]
    private var context: JSContext?

    init(root: URL) { self.root = root }

    private func parser() throws -> JSContext {
        if let context { return context }
        guard let script = Bundle.main.url(forResource: "markdown-attachments", withExtension: "js")
                ?? Bundle.module.url(forResource: "markdown-attachments", withExtension: "js"),
              let js = JSContext() else { throw NotesIndexError("无法载入 Markdown 附件解析器。") }
        js.evaluateScript(try String(contentsOf: script, encoding: .utf8))
        if let error = js.exception { throw NotesIndexError(error.toString()) }
        context = js
        return js
    }

    func rewrite(_ source: URL, at target: URL, created: inout [URL]) throws {
        guard WorkspaceFiles.extensions.contains(source.pathExtension.lowercased()) else { return }
        let data = try Data(contentsOf: target)
        guard let markdown = String(data: data, encoding: .utf8) else { return }
        let js = try parser()
        let parent = target.deletingLastPathComponent()
        var assets: URL?
        var added: [String: URL] = [:]
        var failure: Error?

        let relocate: @convention(block) (String) -> String? = { [unowned self] path in
            guard failure == nil else { return nil }
            let file = URL(fileURLWithPath: path, relativeTo: source.deletingLastPathComponent())
                .resolvingSymlinksInPath().standardizedFileURL
            guard (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
            let copy: URL
            do {
                if let existing = self.copies[file.path] ?? added[file.path] {
                    copy = existing
                } else if (try? WorkspaceFiles.relative(file, in: self.root)) != nil {
                    copy = file
                } else {
                    guard !file.path.hasPrefix(self.root.path + "/"),
                          !WorkspaceFiles.extensions.contains(file.pathExtension.lowercased()) else { return nil }
                    if assets == nil {
                        let name = target.deletingPathExtension().lastPathComponent + ".assets"
                        let folder = WorkspaceFiles.unique(name, at: parent)
                        try WorkspaceFiles.manager.createDirectory(at: folder, withIntermediateDirectories: false)
                        assets = folder
                    }
                    guard let assets else { return nil }
                    copy = WorkspaceFiles.unique(file.lastPathComponent, at: assets)
                    try WorkspaceFiles.manager.copyItem(at: file, to: copy)
                    added[file.path] = copy
                }
                let base = parent.pathComponents
                let parts = copy.pathComponents
                let common = zip(base, parts).prefix(while: { $0.0 == $0.1 }).count
                return (Array(repeating: "..", count: base.count - common) + parts.dropFirst(common)).joined(separator: "/")
            } catch {
                failure = error
                return nil
            }
        }
        // Share new copies with later notes only after this note has been written successfully.
        do {
            let result = js.objectForKeyedSubscript("rewriteMarkdownAttachments").call(withArguments: [markdown, relocate])
            if let failure { throw failure }
            if let error = js.exception { throw NotesIndexError(error.toString()) }
            guard let text = result?.toString() else { throw NotesIndexError("无法改写附件路径。") }
            if !text.utf8.elementsEqual(markdown.utf8) { try Data(text.utf8).write(to: target, options: .atomic) }
            if let assets { created.append(assets) }
            copies.merge(added) { existing, _ in existing }
        } catch {
            if let assets { try? WorkspaceFiles.manager.removeItem(at: assets) }
            throw error
        }
    }
}
