import AppKit
import Combine
import Foundation
import MdAICore

@MainActor
final class NotesLibrary: ObservableObject {
    static let shared = NotesLibrary()
    private let legacyIndex: NotesIndex
    private var index: NotesIndex
    @Published private(set) var workspace: URL?
    private let workspaceDefaults: UserDefaults?
    private let expansionURL: URL
    private var pending: Task<Void, Never>?
    @Published private(set) var revision = 0
    @Published var error: String?
    private(set) var isLoaded = false
    private var snapshot = NotesTreeSnapshot()
    var filesByID: [UUID: NoteItem] { snapshot.filesByID }
    var categoriesByID: [UUID: NoteCategory] { snapshot.categoriesByID }
    var categoryChildren: [UUID?: [UUID]] { snapshot.categoryChildren }
    var fileChildren: [UUID?: [UUID]] { snapshot.fileChildren }
    var affectedFolders: [UUID?]? { snapshot.affectedFolders }
    var files: [NoteItem] { snapshot.files }
    var categories: [NoteCategory] { snapshot.categories }

    init(fileURL: URL? = nil) {
        let dataURL = fileURL ?? NotesPaths.applicationSupport.appendingPathComponent("notes.json")
        legacyIndex = NotesIndex(legacyURL: dataURL)
        index = legacyIndex
        if fileURL != nil { workspaceDefaults = nil }
        else if let profile = ProcessInfo.processInfo.environment["MDAI_PROFILE"], profile.hasPrefix("/") {
            workspaceDefaults = UserDefaults(suiteName: "MdAI.profile." + Data(profile.utf8).base64EncodedString()
                .replacingOccurrences(of: "/", with: "_"))
        } else { workspaceDefaults = .standard }
        expansionURL = dataURL.deletingPathExtension().appendingPathExtension("expanded-categories.json")
    }

    func loadExpandedCategories() -> Set<UUID> {
        guard let data = try? Data(contentsOf: expansionURL),
              let ids = try? JSONDecoder().decode(Set<UUID>.self, from: data) else { return [] }
        return ids
    }

    func saveExpandedCategories(_ ids: Set<UUID>) {
        do {
            try JSONEncoder().encode(ids).write(to: expansionURL, options: .atomic)
        } catch {
            self.error = "无法保存分类展开状态：\(error.localizedDescription)"
        }
    }

    // Serialize commit AND UI publication. A later move must never publish before an earlier import.
    private func perform<T>(reportError: Bool = true, _ operation: @escaping @MainActor () async throws -> T) async -> T? {
        let previous = pending
        let task = Task { @MainActor () -> T? in
            await previous?.value
            do { return try await operation() }
            catch {
                if reportError { self.error = error.localizedDescription }
                return nil
            }
        }
        pending = Task { _ = await task.value }
        return await task.value
    }

    func load() async {
        _ = await perform {
            guard !self.isLoaded else { return }
            if let path = self.workspaceDefaults?.string(forKey: "notes.workspace") {
                do {
                    try await self.activate(URL(fileURLWithPath: path, isDirectory: true))
                    return
                } catch {
                    self.error = "无法打开上次的工作目录「\(path)」。\(error.localizedDescription)"
                }
            }
            try await self.activate(nil)
        }
    }

    private func activate(_ directory: URL?) async throws {
        let root = directory?.resolvingSymlinksInPath().standardizedFileURL
        let next = try root.map(WorkspaceFiles.index) ?? legacyIndex
        var data = try await next.load()
        if let root {
            let missing = data.files.filter {
                (try? WorkspaceFiles.relative($0.fileURL, in: root)) == nil ||
                (try? $0.fileURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) != true
            }
            let ids = Set(missing.map(\.id))
            let known = Set(data.files.filter { !ids.contains($0.id) }.map { $0.fileURL.path })
            let entries = try await Task.detached(priority: .utility) {
                try WorkspaceFiles.discover(root, known: known)
            }.value
            if !ids.isEmpty { _ = try await next.remove(NotesSelection(files: ids)) }
            if !entries.isEmpty { _ = try await next.importScan(NotesImportScan(entries: entries), to: nil) }
            if !ids.isEmpty || !entries.isEmpty { data = try await next.load() }
        }
        let loadedData = data
        let replacement = await Task.detached(priority: .userInitiated) {
            NotesTreeSnapshot(replacingWith: loadedData)
        }.value
        index = next
        snapshot = replacement
        isLoaded = true
        workspace = root
        workspaceDefaults?.set(root?.path, forKey: "notes.workspace")
        revision += 1
    }

    func openWorkspace(_ directory: URL?) async {
        _ = await perform { try await self.activate(directory) }
    }

    func migrateLegacy(to directory: URL) async {
        _ = await perform {
            let root = directory.resolvingSymlinksInPath().standardizedFileURL
            let target = try WorkspaceFiles.index(root)
            let existing = try await target.load()
            let source = try await self.legacyIndex.load()
            let known = Set(existing.files.filter {
                (try? WorkspaceFiles.relative($0.fileURL, in: root)) != nil &&
                    (try? $0.fileURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
            }.map(\.id))
            let missing = Set(existing.files.filter { !known.contains($0.id) }.map(\.id))
            if !missing.isEmpty { _ = try await target.remove(NotesSelection(files: missing)) }
            var copied = NotesLibraryData(categories: source.categories)
            var created: [URL] = []
            let attachments = WorkspaceAttachments(root: root)
            var failed: [String] = []
            for var note in source.files where !known.contains(note.id) {
                let original = note.fileURL.resolvingSymlinksInPath()
                do {
                    guard try original.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                        throw NotesIndexError("请选择一个现有文件。")
                    }
                    if (try? WorkspaceFiles.relative(original, in: root)) == nil {
                        let file = WorkspaceFiles.unique(note.name, at: root)
                        try WorkspaceFiles.manager.copyItem(at: original, to: file)
                        do { try attachments.rewrite(original, at: file, created: &created) }
                        catch {
                            try? WorkspaceFiles.manager.removeItem(at: file)
                            throw error
                        }
                        created.append(file)
                        note.fileURL = file
                    }
                    copied.files.append(note)
                } catch { failed.append("\(note.fileURL.path)（\(error.localizedDescription)）") }
            }
            do { try await target.migrate(copied) }
            catch {
                for file in created.reversed() { try? WorkspaceFiles.manager.removeItem(at: file) }
                throw error
            }
            try await self.activate(root)
            if !failed.isEmpty {
                self.error = "部分笔记未迁入。请在旧库中重新定位，再运行复制。\n" + failed.joined(separator: "\n")
            }
        }
    }

    func createNote(named name: String, category: UUID?, markdown: String = "") async -> URL? {
        await perform {
            guard let root = self.workspace else { throw NotesIndexError("请先打开工作目录。") }
            let file = root.appendingPathComponent(try WorkspaceFiles.noteName(name, extension: "md"))
            try Data(markdown.utf8).write(to: file, options: .withoutOverwriting)
            do {
                let (change, _) = try await self.index.importScan(NotesImportScan(entries: [.file(file)]), to: category)
                await self.apply(change)
                return file
            } catch {
                try? WorkspaceFiles.manager.removeItem(at: file)
                throw error
            }
        }
    }

    func rename(_ id: UUID, to name: String) async -> URL? {
        await perform {
            guard let root = self.workspace, let original = self.filesByID[id]?.fileURL else {
                throw NotesIndexError("请重新选择库内文件。")
            }
            _ = try WorkspaceFiles.relative(original, in: root)
            let target = original.deletingLastPathComponent()
                .appendingPathComponent(try WorkspaceFiles.noteName(name, extension: original.pathExtension))
            guard target.path != original.path else { return original }
            try WorkspaceFiles.manager.moveItem(at: original, to: target)
            do { await self.apply(try await self.index.relocate(id, to: target)) }
            catch {
                try? WorkspaceFiles.manager.moveItem(at: target, to: original)
                throw error
            }
            return target
        }
    }

    func trash(_ id: UUID) async {
        _ = await perform {
            guard let root = self.workspace, let file = self.filesByID[id]?.fileURL else {
                throw NotesIndexError("请重新选择库内文件。")
            }
            _ = try WorkspaceFiles.relative(file, in: root)
            var trash: NSURL?
            try WorkspaceFiles.manager.trashItem(at: file, resultingItemURL: &trash)
            do {
                await self.apply(try await self.index.remove(NotesSelection(files: [id])))
            } catch {
                if let trash { try? WorkspaceFiles.manager.moveItem(at: trash as URL, to: file) }
                throw error
            }
        }
    }

    private func apply(_ change: NotesChange) async {
        let previous = snapshot
        snapshot = await Task.detached(priority: .userInitiated) {
            var next = previous
            next.apply(change)
            return next
        }.value
        revision += 1
    }

    func importEntries(_ urls: [URL], to target: UUID?) async -> NotesImportResult? {
        let root = workspace
        let (scan, inLibrary) = await Task.detached(priority: .utility) {
            guard let root else { return (NotesImportScan.read(urls), NotesImportScan()) }
            let inputs = urls.map { $0.resolvingSymlinksInPath().standardizedFileURL }
            let internalFiles = inputs.filter {
                (try? WorkspaceFiles.relative($0, in: root)) != nil &&
                (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
            }
            let external = inputs.filter { $0.path != root.path && !$0.path.hasPrefix(root.path + "/") }
            return (NotesImportScan.read(external, excluding: root), NotesImportScan.read(internalFiles))
        }.value
        guard !Task.isCancelled else { return nil }
        return await perform {
            let root = self.workspace
            let (materialized, created) = try await Task.detached(priority: .utility) {
                var created: [URL] = []
                do {
                    let materialized = try root.map { try WorkspaceFiles.copy(scan, into: $0, created: &created) } ?? scan
                    return (materialized, created)
                } catch {
                    for file in created.reversed() { try? WorkspaceFiles.manager.removeItem(at: file) }
                    throw error
                }
            }.value
            do {
                var entries = materialized
                entries.entries += inLibrary.entries
                let (change, result) = try await self.index.importScan(entries, to: target)
                await self.apply(change)
                return result
            } catch {
                for file in created.reversed() { try? WorkspaceFiles.manager.removeItem(at: file) }
                throw error
            }
        }
    }

    func dataForPackaging() async -> NotesLibraryData? {
        await perform {
            guard self.isLoaded, !self.files.isEmpty || !self.categories.isEmpty else {
                throw NotesPackageError(message: "笔记库中还没有可打包的内容。")
            }
            return NotesLibraryData(files: self.files, categories: self.categories)
        }
    }

    func registerCreatedNote(_ file: URL) async -> Bool {
        await perform(reportError: false) {
            let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true else { return false }

            let scan = NotesImportScan(entries: [.file(file)])
            let (change, result) = try await self.index.importScan(scan, to: nil)
            if result.duplicates == 1 {
                // A file recreated at a previously registered path keeps its existing entry ID.
                guard let existing = self.filesByID.values.first(where: { $0.fileURL.path == file.path }) else { return false }
                if existing.categoryID != nil {
                    await self.apply(try await self.index.move([existing.id], to: nil))
                }
                return true
            }
            guard result.addedFiles == 1 else { return false }
            await self.apply(change)
            return true
        } ?? false
    }

    @discardableResult
    func move(_ id: UUID, to target: UUID?) async -> Bool {
        await move([id], to: target)
    }

    @discardableResult
    func move(_ ids: Set<UUID>, to target: UUID?) async -> Bool {
        guard !ids.isEmpty else { return false }
        return await perform { await self.apply(try await self.index.move(ids, to: target)); return true } ?? false
    }

    func canMoveCategory(_ id: UUID, to target: UUID?) -> Bool {
        guard let category = categoriesByID[id], category.parentID != target else { return false }
        var parent = target
        var visited: Set<UUID> = [id]
        while let candidate = parent {
            guard visited.insert(candidate).inserted, let ancestor = categoriesByID[candidate] else { return false }
            parent = ancestor.parentID
        }
        return categoryChildren[target]?.contains { categoriesByID[$0]?.name == category.name } != true
    }

    func moveCategory(_ id: UUID, to target: UUID?) async -> Bool {
        await perform {
            guard let change = try await self.index.moveCategory(id, to: target) else { return false }
            await self.apply(change)
            return true
        } ?? false
    }

    func reorderCategory(_ id: UUID, before siblingID: UUID?, in parent: UUID?) async -> Bool {
        await perform {
            guard let change = try await self.index.reorderCategory(id, before: siblingID, in: parent) else { return false }
            await self.apply(change)
            return true
        } ?? false
    }

    func relocate(_ id: UUID, to url: URL) async {
        _ = await perform { await self.apply(try await self.index.relocate(id, to: url)) }
    }
    func remove(_ id: UUID) async {
        let selection = NotesSelection(files: [id])
        await remove(selection, confirmed: selection)
    }

    func removal(for selection: NotesSelection) -> NotesSelection {
        snapshot.removal(for: selection)
    }

    @discardableResult
    func remove(_ selection: NotesSelection, confirmed: NotesSelection) async -> Bool {
        guard !confirmed.isEmpty else { return false }
        return await perform {
            guard self.removal(for: selection) == confirmed else {
                throw NotesIndexError("选中的分类或笔记入口已变化，请重新确认删除范围。")
            }
            if self.workspace != nil {
                await self.apply(try await self.index.removeWorkspaceEntries(confirmed))
            } else {
                await self.apply(try await self.index.remove(confirmed))
            }
            return true
        } ?? false
    }
    func saveCategory(id: UUID?, parentID: UUID?, name: String, icon: String, colorHex: String?) async -> UUID? {
        await perform {
            let (change, id) = try await self.index.saveCategory(id: id, parent: parentID, name: name, icon: icon, color: colorHex)
            await self.apply(change)
            return id
        }
    }
}

private struct NotesTreeSnapshot: Sendable {
    private(set) var filesByID: [UUID: NoteItem] = [:]
    private(set) var categoriesByID: [UUID: NoteCategory] = [:]
    private(set) var categoryChildren: [UUID?: [UUID]] = [:]
    private(set) var fileChildren: [UUID?: [UUID]] = [:]
    private(set) var affectedFolders: [UUID?]?
    private var fileOrder: [UUID] = []
    var files: [NoteItem] { fileOrder.compactMap { filesByID[$0] } }
    var categories: [NoteCategory] { Array(categoriesByID.values) }

    init() {}

    init(replacingWith data: NotesLibraryData) {
        apply(NotesChange(saved: data))
        // Replacing the library invalidates all previous rows, including when the new library is empty.
        affectedFolders = nil
    }

    func removal(for selection: NotesSelection) -> NotesSelection {
        var result = NotesSelection(files: Set(selection.files.filter { filesByID[$0] != nil }))
        var pending = Array(selection.categories)
        while let id = pending.popLast() {
            guard categoriesByID[id] != nil, result.categories.insert(id).inserted else { continue }
            result.files.formUnion(fileChildren[id] ?? [])
            pending.append(contentsOf: categoryChildren[id] ?? [])
        }
        return result
    }

    mutating func apply(_ change: NotesChange) {
        var affected: [UUID?] = []
        var touched = Set<UUID?>()
        func touch(_ id: UUID?) { if touched.insert(id).inserted { affected.append(id) } }
        var detachedByFolder: [UUID?: Set<UUID>] = [:]
        for id in change.removed.files {
            if let old = filesByID.removeValue(forKey: id) {
                detachedByFolder[old.categoryID, default: []].insert(id)
            }
        }
        if !change.removed.files.isEmpty {
            fileOrder.removeAll { change.removed.files.contains($0) }
        }
        for file in change.saved.files {
            if let old = filesByID[file.id], old.categoryID != file.categoryID {
                detachedByFolder[old.categoryID, default: []].insert(file.id)
            }
        }
        for (parent, ids) in detachedByFolder {
            fileChildren[parent]?.removeAll { ids.contains($0) }
            touch(parent)
        }
        for f in change.saved.files {
            if let old = filesByID[f.id] {
                if old.categoryID != f.categoryID {
                    fileChildren[f.categoryID, default: []].append(f.id)
                }
            } else {
                fileChildren[f.categoryID, default: []].append(f.id)
                fileOrder.append(f.id)
            }
            filesByID[f.id] = f
            touch(f.categoryID)
        }
        let notes = filesByID
        for id in affected {
            fileChildren[id]?.sort { a, b in
                let order = (notes[a]?.name ?? "").localizedStandardCompare(notes[b]?.name ?? "")
                return order == .orderedSame ? a.uuidString < b.uuidString : order == .orderedAscending
            }
        }
        for id in change.removed.categories {
            categoriesByID.removeValue(forKey: id)
            fileChildren.removeValue(forKey: id)
        }
        if !change.removed.categories.isEmpty || !change.saved.categories.isEmpty {
            for c in change.saved.categories { categoriesByID[c.id] = c }
            categoryChildren = Dictionary(grouping: categoriesByID.values, by: \.parentID).mapValues {
                $0.sorted { ($0.sortOrder, $0.id.uuidString) < ($1.sortOrder, $1.id.uuidString) }.map(\.id)
            }
            affectedFolders = nil
        } else { affectedFolders = affected }
    }
}
