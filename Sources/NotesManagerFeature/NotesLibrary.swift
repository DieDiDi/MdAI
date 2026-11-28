import Combine
import Foundation
import MdAICore

@MainActor
final class NotesLibrary: ObservableObject {
    static let shared = NotesLibrary()
    private let index: NotesIndex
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
        index = NotesIndex(legacyURL: fileURL ?? NotesPaths.applicationSupport
            .appendingPathComponent("notes.json"))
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
            let data = try await self.index.load()
            self.isLoaded = true
            await self.apply(NotesChange(saved: data))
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
        let scan = await Task.detached(priority: .utility) { NotesImportScan.read(urls) }.value
        guard !Task.isCancelled else { return nil }
        return await perform {
            let (change, result) = try await self.index.importScan(scan, to: target)
            await self.apply(change)
            return result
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
            await self.apply(try await self.index.remove(confirmed))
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
