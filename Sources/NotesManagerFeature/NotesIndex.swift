import Foundation
import MdAICore
import SQLite3

struct NoteItem: Codable, Identifiable, Equatable, Sendable {
    var id = UUID()
    var fileURL: URL
    var categoryID: UUID?
    var name: String { fileURL.lastPathComponent }
}

struct NotesLibraryData: Codable, Sendable {
    var files: [NoteItem] = []
    var categories: [NoteCategory] = []
}

struct NotesSelection: Equatable, Sendable {
    var files: Set<UUID> = []
    var categories: Set<UUID> = []
    var isEmpty: Bool { files.isEmpty && categories.isEmpty }
}

struct NotesChange: Sendable {
    var saved = NotesLibraryData()
    var removed = NotesSelection()
}

struct NotesIndexError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// Owned exclusively by NotesIndex. Each statement lives only for the duration of its call.
private final class NotesConnection {
    let handle: OpaquePointer
    init(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        var db: OpaquePointer?
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK, let db else {
            let reason = db.map { String(cString: sqlite3_errmsg($0)) } ?? "无法打开笔记索引"
            sqlite3_close(db)
            throw NotesIndexError(reason)
        }
        handle = db
        sqlite3_busy_timeout(db, 3000)
        try query("PRAGMA foreign_keys=ON")
    }
    deinit { sqlite3_close(handle) }

    @discardableResult
    func query(_ sql: String, _ args: [String?] = []) throws -> [[String?]] {
        var stmt: OpaquePointer?
        defer { sqlite3_finalize(stmt) }
        func check(_ code: Int32) throws {
            if code != SQLITE_OK { throw NotesIndexError(String(cString: sqlite3_errmsg(handle))) }
        }
        try check(sqlite3_prepare_v2(handle, sql, -1, &stmt, nil))
        for (i, value) in args.enumerated() {
            let index = Int32(i + 1)
            if let value {
                try check(sqlite3_bind_text(stmt, index, value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self)))
            } else { try check(sqlite3_bind_null(stmt, index)) }
        }
        var rows = [[String?]]()
        while true {
            switch sqlite3_step(stmt) {
            case SQLITE_DONE: return rows
            case SQLITE_ROW:
                rows.append((0..<sqlite3_column_count(stmt)).map { i in
                    sqlite3_column_text(stmt, i).map { String(cString: $0) }
                })
            default: throw NotesIndexError(String(cString: sqlite3_errmsg(handle)))
            }
        }
    }

    func transaction<T>(_ body: () throws -> T) throws -> T {
        try query("BEGIN IMMEDIATE")
        do {
            let result = try body()
            try query("COMMIT")
            return result
        } catch {
            _ = try? query("ROLLBACK")
            throw error
        }
    }
}

actor NotesIndex {
    let legacyURL: URL
    private var connection: NotesConnection?
    let workspace: URL?
    init(legacyURL: URL, workspace: URL? = nil) {
        self.legacyURL = legacyURL
        self.workspace = workspace
    }

    private func storedPath(_ file: URL) throws -> String {
        guard let workspace else { return file.resolvingSymlinksInPath().standardizedFileURL.path }
        return try WorkspaceFiles.relative(file, in: workspace)
    }

    func migrate(_ data: NotesLibraryData) throws {
        let db = try database()
        try db.transaction {
            for category in data.categories where try db.query("SELECT 1 FROM categories WHERE id=?", [category.id.uuidString]).isEmpty {
                try insert(category, in: db)
            }
            for file in data.files {
                if try db.query("SELECT 1 FROM files WHERE path=?", [try storedPath(file.fileURL)]).isEmpty {
                    try insert(file, in: db)
                } else {
                    try db.query("UPDATE files SET category=? WHERE path=?", [file.categoryID?.uuidString, try storedPath(file.fileURL)])
                }
            }
        }
    }

    private func database() throws -> NotesConnection {
        guard let connection else { throw NotesIndexError("笔记索引尚未加载。") }
        return connection
    }

    func load() throws -> NotesLibraryData {
        let db = try NotesConnection(legacyURL.deletingPathExtension().appendingPathExtension("sqlite"))
        let data = try db.transaction {
            let version = try db.query("PRAGMA user_version").first?.first
            var legacy: NotesLibraryData?
            if version == "0" {
                try db.query("""
                    CREATE TABLE categories(id TEXT PRIMARY KEY NOT NULL, parent TEXT REFERENCES categories(id)
                    DEFERRABLE INITIALLY DEFERRED, name TEXT NOT NULL, name_key TEXT NOT NULL, icon TEXT NOT NULL,
                    color TEXT, position INTEGER NOT NULL, created REAL NOT NULL, updated REAL NOT NULL)
                    """)
                try db.query("CREATE INDEX categories_parent_name ON categories(parent,name_key)")
                try db.query("""
                    CREATE TABLE files(id TEXT PRIMARY KEY NOT NULL, path TEXT NOT NULL UNIQUE,
                    category TEXT REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED)
                    """)
                try db.query("CREATE INDEX files_category ON files(category)")
                if workspace == nil, FileManager.default.fileExists(atPath: legacyURL.path) {
                    let decoder = JSONDecoder()
                    decoder.dateDecodingStrategy = .iso8601
                    let old = try decoder.decode(NotesLibraryData.self, from: Data(contentsOf: legacyURL))
                    legacy = old
                    for c in old.categories { try insert(c, in: db) }
                    for f in old.files {
                        guard f.fileURL.isFileURL else { throw NotesIndexError("旧索引包含无效的文件地址。") }
                        try insert(f, in: db)
                    }
                }
                try db.query("PRAGMA user_version=1")
            } else if version != "1" { throw NotesIndexError("笔记索引版本不受支持。") }
            let loaded = try NotesLibraryData(files: files(in: db, where: "ORDER BY rowid"), categories: categories(in: db, where: "ORDER BY rowid"))
            if let legacy {
                guard loaded.categories.map(\.id) == legacy.categories.map(\.id),
                      loaded.categories.map(\.parentID) == legacy.categories.map(\.parentID),
                      loaded.files.map(\.id) == legacy.files.map(\.id),
                      loaded.files.map(\.categoryID) == legacy.files.map(\.categoryID),
                      loaded.files.map({ $0.fileURL.path }) == legacy.files.map({ $0.fileURL.resolvingSymlinksInPath().standardizedFileURL.path })
                else { throw NotesIndexError("旧索引校验失败，已取消迁移。") }
            }
            return loaded
        }
        connection = db
        return data
    }

    private func categories(in db: NotesConnection, where clause: String = "", _ args: [String?] = []) throws -> [NoteCategory] {
        try db.query("SELECT id,parent,name,icon,color,position,created,updated FROM categories " + clause, args).map { r in
            guard let id = UUID(uuidString: r[0] ?? ""), let name = r[2], let icon = r[3],
                  let order = Int(r[5] ?? ""), let created = Double(r[6] ?? ""), let updated = Double(r[7] ?? "")
            else { throw NotesIndexError("分类记录损坏。") }
            return NoteCategory(id: id, name: name, parentID: r[1].flatMap(UUID.init(uuidString:)),
                icon: icon, colorHex: r[4], sortOrder: order, createdAt: Date(timeIntervalSinceReferenceDate: created),
                updatedAt: Date(timeIntervalSinceReferenceDate: updated))
        }
    }

    private func files(in db: NotesConnection, where clause: String = "", _ args: [String?] = []) throws -> [NoteItem] {
        try db.query("SELECT id,path,category FROM files " + clause, args).map { r in
            guard let id = UUID(uuidString: r[0] ?? ""), let path = r[1] else { throw NotesIndexError("文件记录损坏。") }
            let url: URL
            if let workspace {
                url = workspace.appendingPathComponent(path)
                guard !path.isEmpty, path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({
                    !$0.isEmpty && $0 != "." && $0 != ".."
                }), !path.hasPrefix(".mdai/") else { throw NotesIndexError("工作目录中的路径无效。") }
            } else { url = URL(fileURLWithPath: path) }
            return NoteItem(id: id, fileURL: url, categoryID: r[2].flatMap(UUID.init(uuidString:)))
        }
    }

    private func insert(_ c: NoteCategory, in db: NotesConnection) throws {
        try db.query("INSERT INTO categories VALUES(?,?,?,?,?,?,?,?,?)", [c.id.uuidString, c.parentID?.uuidString,
            c.name, c.name.precomposedStringWithCanonicalMapping, c.icon, c.colorHex, String(c.sortOrder),
            String(c.createdAt.timeIntervalSinceReferenceDate), String(c.updatedAt.timeIntervalSinceReferenceDate)])
    }

    private func insert(_ f: NoteItem, in db: NotesConnection) throws {
        try db.query("INSERT INTO files VALUES(?,?,?)", [f.id.uuidString,
            try storedPath(f.fileURL), f.categoryID?.uuidString])
    }

    private func checkTarget(_ id: UUID?, in db: NotesConnection) throws {
        if let id, try db.query("SELECT 1 FROM categories WHERE id=?", [id.uuidString]).isEmpty {
            throw NotesIndexError("目标分类已不存在。")
        }
    }

    private func checkCategoryName(_ name: String, parent: UUID?, excluding id: UUID, in db: NotesConnection) throws {
        let key = name.precomposedStringWithCanonicalMapping
        if try !db.query("SELECT 1 FROM categories WHERE parent IS ? AND name_key=? AND id<>?",
                         [parent?.uuidString, key, id.uuidString]).isEmpty {
            throw NotesIndexError("同一级已存在名为「\(name)」的分类。")
        }
    }

    private func nextCategoryPosition(in db: NotesConnection) throws -> Int {
        Int(try db.query("SELECT COALESCE(MAX(position),-1)+1 FROM categories")[0][0] ?? "") ?? 0
    }

    func importScan(_ scan: NotesImportScan, to target: UUID?) throws -> (NotesChange, NotesImportResult) {
        let db = try database()
        return try db.transaction {
            try checkTarget(target, in: db)
            var change = NotesChange()
            var result = NotesImportResult(skipped: scan.skipped)
            var next = try nextCategoryPosition(in: db)
            func add(_ entry: NotesImportScan.Entry, to parent: UUID?) throws -> UUID? {
                switch entry {
                case .folder(let name, let children):
                    let key = name.precomposedStringWithCanonicalMapping
                    let rows = try db.query("SELECT id FROM categories WHERE parent IS ? AND name_key=? ORDER BY position,id LIMIT 1", [parent?.uuidString,key])
                    let id: UUID
                    if let row = rows.first, let existing = UUID(uuidString: row[0] ?? "") { id = existing }
                    else {
                        let c = NoteCategory(name: name, parentID: parent, sortOrder: next)
                        try insert(c, in: db)
                        change.saved.categories.append(c)
                        result.createdCategoryIDs.insert(c.id)
                        next += 1
                        id = c.id
                    }
                    for child in children { _ = try add(child, to: id) }
                    return id
                case .file(let url):
                    let item = NoteItem(fileURL: url, categoryID: parent)
                    try db.query("INSERT INTO files VALUES(?,?,?) ON CONFLICT(path) DO NOTHING", [item.id.uuidString, try storedPath(url), parent?.uuidString])
                    if sqlite3_changes(db.handle) == 0 { result.duplicates += 1 }
                    else {
                        change.saved.files.append(item)
                        result.addedFiles += 1
                    }
                    return nil
                }
            }
            var roots = Set<UUID>()
            for entry in scan.entries {
                if case .folder = entry, let id = try add(entry, to: target), roots.insert(id).inserted {
                    result.rootCategoryIDs.append(id)
                }
            }
            for entry in scan.entries { if case .file = entry { _ = try add(entry, to: target) } }
            return (change, result)
        }
    }

    func move(_ ids: Set<UUID>, to target: UUID?) throws -> NotesChange {
        let db = try database()
        return try db.transaction {
            try checkTarget(target, in: db)
            var moved: [NoteItem] = []
            try forIDBatches(ids) { placeholders, arguments in
                try db.query("UPDATE files SET category=? WHERE id IN (\(placeholders))", [target?.uuidString] + arguments)
                guard sqlite3_changes(db.handle) == arguments.count else {
                    throw NotesIndexError("有选中的笔记入口已移除，请重新选择。")
                }
                moved.append(contentsOf: try files(in: db, where: "WHERE id IN (\(placeholders))", arguments))
            }
            return NotesChange(saved: NotesLibraryData(files: moved))
        }
    }

    func moveCategory(_ id: UUID, to target: UUID?) throws -> NotesChange? {
        let db = try database()
        return try db.transaction {
            guard var category = try categories(in: db, where: "WHERE id=?", [id.uuidString]).first else {
                throw NotesIndexError("分类已移除。")
            }
            guard category.parentID != target else { return nil }
            try checkTarget(target, in: db)
            if let target {
                // UNION terminates even if a previous index contains a cycle.
                let root = try db.query("""
                    WITH RECURSIVE ancestors(id, parent) AS (
                        SELECT id, parent FROM categories WHERE id=?
                        UNION
                        SELECT c.id, c.parent FROM categories c JOIN ancestors a ON c.id=a.parent
                    )
                    SELECT 1 FROM ancestors WHERE parent IS NULL
                      AND NOT EXISTS (SELECT 1 FROM ancestors WHERE id=?)
                    """, [target.uuidString, id.uuidString])
                guard !root.isEmpty else {
                    throw NotesIndexError("不能把分类移动到自己或其下级分类中。")
                }
            }
            try checkCategoryName(category.name, parent: target, excluding: id, in: db)
            category.parentID = target
            category.sortOrder = try nextCategoryPosition(in: db)
            category.updatedAt = Date()
            try db.query("UPDATE categories SET parent=?,position=?,updated=? WHERE id=?",
                         [target?.uuidString, String(category.sortOrder),
                          String(category.updatedAt.timeIntervalSinceReferenceDate), id.uuidString])
            return NotesChange(saved: NotesLibraryData(categories: [category]))
        }
    }

    func reorderCategory(_ id: UUID, before siblingID: UUID?, in parent: UUID?) throws -> NotesChange? {
        let db = try database()
        return try db.transaction {
            var siblings = try categories(in: db, where: "WHERE parent IS ? ORDER BY position,id", [parent?.uuidString])
            guard let from = siblings.firstIndex(where: { $0.id == id }) else {
                throw NotesIndexError("要排序的分类已移除或不在这一层。")
            }
            guard siblingID != id else { return nil }
            let moved = siblings.remove(at: from)
            let to: Int
            if let siblingID {
                guard let destination = siblings.firstIndex(where: { $0.id == siblingID }) else {
                    throw NotesIndexError("排序目标已移除或不在这一层。")
                }
                to = destination
            } else {
                to = siblings.count
            }
            guard to != from else { return nil }
            siblings.insert(moved, at: to)

            var changed: [NoteCategory] = []
            for (position, var category) in siblings.enumerated() where category.sortOrder != position {
                category.sortOrder = position
                try db.query("UPDATE categories SET position=? WHERE id=?", [String(position), category.id.uuidString])
                changed.append(category)
            }
            return NotesChange(saved: NotesLibraryData(categories: changed))
        }
    }

    func relocate(_ id: UUID, to url: URL) throws -> NotesChange {
        let db = try database()
        let file = url.resolvingSymlinksInPath().standardizedFileURL
        guard file.isFileURL, try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw NotesIndexError("请选择一个现有文件。")
        }
        return try db.transaction {
            if try !db.query("SELECT 1 FROM files WHERE path=? AND id<>?", [try storedPath(file), id.uuidString]).isEmpty {
                throw NotesIndexError("这个文件已经登记。")
            }
            try db.query("UPDATE files SET path=? WHERE id=?", [try storedPath(file),id.uuidString])
            return try NotesChange(saved: NotesLibraryData(files: files(in: db, where: "WHERE id=?", [id.uuidString])))
        }
    }

    private func forIDBatches(_ ids: Set<UUID>, _ body: (String, [String?]) throws -> Void) rethrows {
        let arguments = ids.map { Optional($0.uuidString) }
        let batchSize = 500
        for start in stride(from: 0, to: arguments.count, by: batchSize) {
            let batch = Array(arguments[start..<min(start + batchSize, arguments.count)])
            try body(Array(repeating: "?", count: batch.count).joined(separator: ","), batch)
        }
    }

    func removeWorkspaceEntries(_ selection: NotesSelection) throws -> NotesChange {
        let db = try database()
        return try db.transaction {
            var change = NotesChange(removed: NotesSelection(categories: selection.categories))
            try forIDBatches(selection.files) { placeholders, arguments in
                try db.query("UPDATE files SET category=NULL WHERE id IN (\(placeholders))", arguments)
                change.saved.files += try files(in: db, where: "WHERE id IN (\(placeholders))", arguments)
            }
            try forIDBatches(selection.categories) { placeholders, arguments in
                try db.query("DELETE FROM categories WHERE id IN (\(placeholders))", arguments)
            }
            return change
        }
    }

    func remove(_ selection: NotesSelection) throws -> NotesChange {
        let db = try database()
        return try db.transaction {
            try forIDBatches(selection.files) { placeholders, arguments in
                try db.query("DELETE FROM files WHERE id IN (\(placeholders))", arguments)
                guard sqlite3_changes(db.handle) == arguments.count else {
                    throw NotesIndexError("有选中的笔记入口已移除，请重新选择。")
                }
            }
            try forIDBatches(selection.categories) { placeholders, arguments in
                try db.query("DELETE FROM categories WHERE id IN (\(placeholders))", arguments)
                guard sqlite3_changes(db.handle) == arguments.count else {
                    throw NotesIndexError("有选中的分类已移除，请重新选择。")
                }
            }
            return NotesChange(removed: selection)
        }
    }

    func saveCategory(id: UUID?, parent: UUID?, name: String, icon: String, color: String?) throws -> (NotesChange, UUID) {
        let db = try database()
        return try db.transaction {
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { throw NotesIndexError("请输入分类名称。") }
            var c: NoteCategory
            if let id {
                guard let existing = try categories(in: db, where: "WHERE id=?", [id.uuidString]).first else {
                    throw NotesIndexError("分类已移除。")
                }
                c = existing
            } else {
                try checkTarget(parent, in: db)
                let next = try nextCategoryPosition(in: db)
                c = NoteCategory(name: name, parentID: parent, sortOrder: next)
            }
            if id == nil || c.name != name {
                try checkCategoryName(name, parent: c.parentID, excluding: c.id, in: db)
            }
            let key = name.precomposedStringWithCanonicalMapping
            c.name = name
            c.icon = icon
            c.colorHex = color
            c.updatedAt = Date()
            if id == nil { try insert(c, in: db) }
            else { try db.query("UPDATE categories SET name=?,name_key=?,icon=?,color=?,updated=? WHERE id=?", [name,key,icon,color,String(c.updatedAt.timeIntervalSinceReferenceDate),c.id.uuidString]) }
            return (NotesChange(saved: NotesLibraryData(categories: [c])), c.id)
        }
    }

}
