import Foundation
import Testing
import MdAICore
@testable import NotesManagerFeature

@Suite @MainActor
struct NotesLibraryTests {
    @Test func fileRegistrationRelocationAndRemovalPersist() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("中文 文件.md")
        try "# Original".write(to: file, atomically: true, encoding: .utf8)
        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let parent = try #require(await library.saveCategory(id: nil, parentID: nil, name: "父分类", icon: "folder", colorHex: nil))
        let child = try #require(await library.saveCategory(id: nil, parentID: parent, name: "子分类", icon: "folder", colorHex: nil))
        _ = await library.importEntries([file, file], to: child)
        #expect(library.files.count == 1)
        let item = try #require(library.files.first)
        await library.move(item.id, to: parent)
        #expect(library.files.first?.categoryID == parent)
        let moved = root.appendingPathComponent("moved.md")
        try FileManager.default.moveItem(at: file, to: moved)
        await library.relocate(item.id, to: moved)
        let restored = NotesLibrary(fileURL: dataURL)
        await restored.load()
        #expect(restored.files.first?.id == item.id)
        #expect(restored.files.first?.fileURL == moved)
        #expect(restored.files.first?.categoryID == parent)
        await restored.remove(item.id)
        #expect(restored.files.isEmpty)
        #expect(try String(contentsOf: moved, encoding: .utf8) == "# Original")
    }

    @Test func removesSelectedBranchesAndLooseEntriesWithoutDeletingFiles() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let folder = root.appendingPathComponent("父类/子类/孙类", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let nested = folder.appendingPathComponent("下级.md")
        let loose = root.appendingPathComponent("选中.md")
        let kept = root.appendingPathComponent("保留.md")
        for file in [nested, loose, kept] { try file.lastPathComponent.write(to: file, atomically: true, encoding: .utf8) }
        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let outside = try #require(await library.saveCategory(id: nil, parentID: nil, name: "外层", icon: "folder", colorHex: nil))
        _ = await library.importEntries([root.appendingPathComponent("父类")], to: outside)
        _ = await library.importEntries([loose, kept], to: nil)
        let parent = try #require(library.categories.first { $0.name == "父类" })
        let child = try #require(library.categories.first { $0.name == "子类" })
        let descendant = try #require(library.categories.first { $0.name == "孙类" })
        let nestedID = try #require(library.files.first { $0.fileURL == nested }?.id)
        let looseID = try #require(library.files.first { $0.fileURL == loose }?.id)
        let keptID = try #require(library.files.first { $0.fileURL == kept }?.id)
        let selection = NotesSelection(files: [looseID, nestedID], categories: [parent.id, child.id])
        let confirmed = library.removal(for: selection)
        #expect(confirmed == NotesSelection(files: [nestedID, looseID], categories: [parent.id, child.id, descendant.id]))

        #expect(await library.move(keptID, to: child.id))
        #expect(!(await library.remove(selection, confirmed: confirmed)))
        #expect(library.files.count == 3)
        #expect(await library.move(keptID, to: nil))
        #expect(await library.remove(selection, confirmed: confirmed))
        #expect(library.files.map(\.id) == [keptID])
        #expect(library.categories.map(\.id) == [outside])

        let restored = NotesLibrary(fileURL: dataURL)
        await restored.load()
        #expect(restored.files.map(\.id) == [keptID])
        #expect(restored.categories.map(\.id) == [outside])
        for file in [nested, loose, kept] {
            #expect(try String(contentsOf: file, encoding: .utf8) == file.lastPathComponent)
        }
    }

    @Test func movesMultipleEntriesTogetherAndRollsBackIfAnyEntryIsMissing() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let urls = ["一.md", "二.md", "三.md"].map { root.appendingPathComponent($0) }
        for url in urls { try "".write(to: url, atomically: true, encoding: .utf8) }
        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        _ = await library.importEntries(urls, to: nil)
        let target = try #require(await library.saveCategory(id: nil, parentID: nil, name: "目标", icon: "folder", colorHex: nil))
        let ids = Set(library.files.prefix(2).map(\.id))
        #expect(!(await library.move(ids.union([UUID()]), to: target)))
        #expect(library.fileChildren[nil]?.count == 3)
        #expect(await library.move(ids, to: target))
        #expect(Set(library.fileChildren[target] ?? []) == ids)
        #expect(library.fileChildren[nil]?.count == 1)
        let restored = NotesLibrary(fileURL: dataURL)
        await restored.load()
        #expect(Set(restored.fileChildren[target] ?? []) == ids)
        #expect(restored.fileChildren[nil]?.count == 1)
    }

    @Test func movesCategoryIntoAndOutOfNestedParentsKeepingItsSubtree() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let dataURL = root.appendingPathComponent("notes.json")
        let file = root.appendingPathComponent("分支里的笔记.md")
        try "# 原始内容".write(to: file, atomically: true, encoding: .utf8)
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let original = try #require(await library.saveCategory(id: nil, parentID: nil, name: "原分类", icon: "folder", colorHex: nil))
        let branch = try #require(await library.saveCategory(id: nil, parentID: original, name: "待移动", icon: "star", colorHex: "blue"))
        let child = try #require(await library.saveCategory(id: nil, parentID: branch, name: "下级", icon: "folder", colorHex: nil))
        let destination = try #require(await library.saveCategory(id: nil, parentID: nil, name: "目标", icon: "folder", colorHex: nil))
        let nested = try #require(await library.saveCategory(id: nil, parentID: destination, name: "嵌套目标", icon: "folder", colorHex: nil))
        let sibling = try #require(await library.saveCategory(id: nil, parentID: nested, name: "已有分类", icon: "folder", colorHex: nil))
        _ = await library.importEntries([file], to: child)
        let note = try #require(library.files.first)
        let initial = try #require(library.categoriesByID[branch])

        #expect(library.canMoveCategory(branch, to: nested))
        #expect(await library.moveCategory(branch, to: nested))
        #expect(library.categoryChildren[nested] == [sibling, branch])
        #expect(library.categoryChildren[original, default: []].isEmpty)

        let restored = NotesLibrary(fileURL: dataURL)
        await restored.load()
        #expect(restored.categoryChildren[nested] == [sibling, branch])
        #expect(restored.categoriesByID[child]?.parentID == branch)
        #expect(restored.filesByID[note.id] == note)
        #expect(await restored.moveCategory(branch, to: destination))
        #expect(restored.categoryChildren[destination] == [nested, branch])
        #expect(await restored.moveCategory(branch, to: nil))
        #expect(restored.categoryChildren[nil] == [original, destination, branch])

        let reopened = NotesLibrary(fileURL: dataURL)
        await reopened.load()
        let moved = try #require(reopened.categoriesByID[branch])
        #expect(moved.parentID == nil)
        #expect(moved.icon == initial.icon)
        #expect(moved.colorHex == initial.colorHex)
        #expect(moved.createdAt == initial.createdAt)
        #expect(reopened.categoryChildren[branch] == [child])
        #expect(reopened.filesByID[note.id] == note)
        #expect(try String(contentsOf: file, encoding: .utf8) == "# 原始内容")
    }

    @Test func rejectsInvalidCategoryMovesWithoutPublishingChanges() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let source = try #require(await library.saveCategory(id: nil, parentID: nil, name: "Café", icon: "folder", colorHex: nil))
        let child = try #require(await library.saveCategory(id: nil, parentID: source, name: "子", icon: "folder", colorHex: nil))
        let descendant = try #require(await library.saveCategory(id: nil, parentID: child, name: "孙", icon: "folder", colorHex: nil))
        let destination = try #require(await library.saveCategory(id: nil, parentID: nil, name: "目标", icon: "folder", colorHex: nil))
        _ = try #require(await library.saveCategory(id: nil, parentID: destination, name: "Cafe\u{301}", icon: "folder", colorHex: nil))
        let revision = library.revision
        let categories = library.categoriesByID

        #expect(!library.canMoveCategory(source, to: nil))
        #expect(!(await library.moveCategory(source, to: nil)))
        #expect(library.error == nil)
        for target in [source, descendant, destination, UUID()] {
            #expect(!library.canMoveCategory(source, to: target))
            #expect(!(await library.moveCategory(source, to: target)))
            #expect(library.error != nil)
        }
        #expect(!(await library.moveCategory(UUID(), to: nil)))
        #expect(library.revision == revision)
        #expect(library.categoriesByID == categories)

        let restored = NotesLibrary(fileURL: dataURL)
        await restored.load()
        #expect(restored.categoriesByID == categories)
    }

    @Test func storesExpandedCategoriesForReopeningTheSameLibrary() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        #expect(library.loadExpandedCategories().isEmpty)
        await library.load()
        let parent = try #require(await library.saveCategory(id: nil, parentID: nil, name: "父类", icon: "folder", colorHex: nil))
        let child = try #require(await library.saveCategory(id: nil, parentID: parent, name: "子类", icon: "folder", colorHex: nil))
        library.saveExpandedCategories([parent, child])
        let restored = NotesLibrary(fileURL: dataURL)
        #expect(restored.loadExpandedCategories() == [parent, child])

        restored.saveExpandedCategories([child])
        let reopened = NotesLibrary(fileURL: dataURL)
        #expect(reopened.loadExpandedCategories() == [child])
        #expect(NotesLibrary(fileURL: root.appendingPathComponent("other.json")).loadExpandedCategories().isEmpty)
    }

    @Test func reordersRootAndNestedSiblingsAndPreservesTheirContents() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let dataURL = root.appendingPathComponent("notes.json")
        let first = NoteCategory(name: "首个", sortOrder: 10)
        let second = NoteCategory(name: "第二个", sortOrder: 20)
        let third = NoteCategory(name: "第三个", sortOrder: 30)
        let childA = NoteCategory(name: "子类甲", parentID: second.id)
        let childB = NoteCategory(name: "子类乙", parentID: second.id)
        let noteURL = root.appendingPathComponent("笔记.md")
        try "# 内容".write(to: noteURL, atomically: true, encoding: .utf8)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        try encoder.encode(NotesLibraryData(files: [NoteItem(fileURL: noteURL, categoryID: childA.id)],
                                           categories: [first, second, third, childA, childB])).write(to: dataURL)
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let oldChildren = try #require(library.categoryChildren[second.id])
        library.saveExpandedCategories([second.id, childA.id])
        let note = try #require(library.files.first)

        #expect(await library.reorderCategory(third.id, before: first.id, in: nil))
        #expect(library.categoryChildren[nil] == [third.id, first.id, second.id])
        #expect(await library.reorderCategory(third.id, before: nil, in: nil))
        #expect(library.categoryChildren[nil] == [first.id, second.id, third.id])
        #expect(await library.reorderCategory(oldChildren[1], before: oldChildren[0], in: second.id))
        #expect(library.categoryChildren[second.id] == [oldChildren[1], oldChildren[0]])
        let revision = library.revision
        #expect(!(await library.reorderCategory(oldChildren[1], before: oldChildren[0], in: second.id)))
        #expect(!(await library.reorderCategory(first.id, before: first.id, in: nil)))
        #expect(!(await library.reorderCategory(first.id, before: childA.id, in: nil)))
        #expect(!(await library.reorderCategory(childA.id, before: first.id, in: nil)))
        #expect(library.revision == revision)

        let reopened = NotesLibrary(fileURL: dataURL)
        await reopened.load()
        #expect(reopened.categoryChildren[nil] == [first.id, second.id, third.id])
        #expect(reopened.categoryChildren[second.id] == [oldChildren[1], oldChildren[0]])
        #expect(reopened.loadExpandedCategories() == [second.id, childA.id])
        #expect(reopened.filesByID[note.id] == note)
        #expect(try String(contentsOf: noteURL, encoding: .utf8) == "# 内容")
    }

    @Test func symbolicLinksDeduplicateAndRelocationCannotMergeEntries() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let first = root.appendingPathComponent("one.md")
        let second = root.appendingPathComponent("two.md")
        let alias = root.appendingPathComponent("alias.md")
        try "one".write(to: first, atomically: true, encoding: .utf8)
        try "two".write(to: second, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: first)
        let library = NotesLibrary(fileURL: root.appendingPathComponent("notes.json"))
        await library.load()
        _ = await library.importEntries([first, alias, second], to: nil)
        #expect(library.files.count == 2)
        let item = try #require(library.files.first)
        await library.relocate(item.id, to: second)
        #expect(library.error != nil)
        #expect(library.files.first?.fileURL == first)
    }

    @Test func folderAndLooseFileImportMirrorsTreeUnderDropTarget() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }

        let folder = root.appendingPathComponent("工作 笔记", isDirectory: true)
        let chapter = folder.appendingPathComponent("章节", isDirectory: true)
        let empty = chapter.appendingPathComponent("空目录", isDirectory: true)
        try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)

        let overview = folder.appendingPathComponent("总览.md")
        let chapterFile = chapter.appendingPathComponent("第一章.md")
        let looseFile = root.appendingPathComponent("独立 笔记.md")
        try "# 总览".write(to: overview, atomically: true, encoding: .utf8)
        try "# 第一章".write(to: chapterFile, atomically: true, encoding: .utf8)
        try "# 独立笔记".write(to: looseFile, atomically: true, encoding: .utf8)

        let library = NotesLibrary(fileURL: root.appendingPathComponent("notes.json"))
        await library.load()
        let parentID = try #require(await library.saveCategory(id: nil, parentID: nil, name: "目标", icon: "folder", colorHex: nil))
        let imported = await library.importEntries([folder, looseFile], to: parentID)
        let result = try #require(imported)
        let rootCategory = try #require(library.categories.first { $0.name == folder.lastPathComponent })
        let chapterCategory = try #require(library.categories.first { $0.name == chapter.lastPathComponent })
        let emptyCategory = try #require(library.categories.first { $0.name == empty.lastPathComponent })

        #expect(result.addedFiles == 3)
        #expect(result.createdCategories == 3)
        #expect(result.duplicates == 0)
        #expect(result.skipped == 0)
        #expect(result.rootCategoryIDs == [rootCategory.id])
        #expect(rootCategory.parentID == parentID)
        #expect(chapterCategory.parentID == rootCategory.id)
        #expect(emptyCategory.parentID == chapterCategory.id)
        #expect(library.files.first { $0.fileURL == overview }?.categoryID == rootCategory.id)
        #expect(library.files.first { $0.fileURL == chapterFile }?.categoryID == chapterCategory.id)
        #expect(library.files.first { $0.fileURL == looseFile }?.categoryID == parentID)
        #expect(try String(contentsOf: chapterFile, encoding: .utf8) == "# 第一章")
    }

    @Test func repeatedImportReusesPersistedCategoriesWithoutStoringFolderOrigins() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let folder = root.appendingPathComponent("项目资料", isDirectory: true)
        let chapter = folder.appendingPathComponent("会议纪要", isDirectory: true)
        try FileManager.default.createDirectory(at: chapter, withIntermediateDirectories: true)
        let existing = chapter.appendingPathComponent("手工登记.md")
        let old = chapter.appendingPathComponent("上周.md")
        try "原有手工登记".write(to: existing, atomically: true, encoding: .utf8)
        try "上周纪要".write(to: old, atomically: true, encoding: .utf8)

        let dataURL = root.appendingPathComponent("notes.json")
        let library = NotesLibrary(fileURL: dataURL)
        await library.load()
        let originalID = try #require(await library.saveCategory(id: nil, parentID: nil, name: "手工分类", icon: "folder", colorHex: nil))
        _ = await library.importEntries([existing], to: originalID)
        let existingID = try #require(library.files.first?.id)
        let imported = await library.importEntries([folder], to: nil)
        let first = try #require(imported)
        let chapterID = try #require(library.categories.first { $0.name == chapter.lastPathComponent }?.id)
        #expect(first.createdCategories == 2)
        #expect(first.addedFiles == 1)
        #expect(first.duplicates == 1)
        #expect(FileManager.default.fileExists(atPath: dataURL.deletingPathExtension().appendingPathExtension("sqlite").path))
        #expect(!FileManager.default.fileExists(atPath: dataURL.path))

        let newFile = chapter.appendingPathComponent("本周.md")
        try "本周纪要".write(to: newFile, atomically: true, encoding: .utf8)
        let reopened = NotesLibrary(fileURL: dataURL)
        await reopened.load()
        let repeated = await reopened.importEntries([folder], to: nil)
        let second = try #require(repeated)

        #expect(second.rootCategoryIDs == first.rootCategoryIDs)
        #expect(second.createdCategories == 0)
        #expect(second.addedFiles == 1)
        #expect(second.duplicates == 2)
        #expect(reopened.categories.count == 3)
        #expect(reopened.files.first { $0.fileURL == newFile }?.categoryID == chapterID)
        #expect(reopened.files.first { $0.fileURL == existing }?.id == existingID)
        #expect(reopened.files.first { $0.fileURL == existing }?.categoryID == originalID)
    }

    @Test func sameNamedFoldersReuseTheCategoryAtTheDropTargetAndSkipDirectoryLinks() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let first = root.appendingPathComponent("来源一/同名", isDirectory: true)
        let second = root.appendingPathComponent("来源二/同名", isDirectory: true)
        try FileManager.default.createDirectory(at: first, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: second, withIntermediateDirectories: true)

        let original = first.appendingPathComponent("第一篇.md")
        let other = second.appendingPathComponent("第二篇.md")
        let loose = root.appendingPathComponent("未分类.md")
        let loop = first.appendingPathComponent("循环目录")
        let alias = root.appendingPathComponent("第一篇 链接.md")
        try "第一篇".write(to: original, atomically: true, encoding: .utf8)
        try "第二篇".write(to: other, atomically: true, encoding: .utf8)
        try "未分类".write(to: loose, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: loop, withDestinationURL: first)
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: original)

        let library = NotesLibrary(fileURL: root.appendingPathComponent("notes.json"))
        await library.load()
        let imported = await library.importEntries([alias, first, second, loose], to: nil)
        let result = try #require(imported)
        let firstCategory = try #require(library.files.first { $0.fileURL == original }?.categoryID)
        let secondCategory = try #require(library.files.first { $0.fileURL == other }?.categoryID)

        #expect(result.addedFiles == 3)
        #expect(result.createdCategories == 1)
        #expect(result.duplicates == 1)
        #expect(result.skipped == 1)
        #expect(Set(result.rootCategoryIDs) == [firstCategory])
        #expect(library.categories.map(\.name) == ["同名"])
        #expect(library.categories.first?.parentID == nil)
        #expect(firstCategory == secondCategory)
        let rootEntry = try #require(library.files.first { $0.fileURL == loose })
        #expect(library.fileChildren[nil] == [rootEntry.id])
    }

    @Test func migrationPreservesIDsLegacyNamesAndRepeatMoves() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let json = root.appendingPathComponent("notes.json")
        let a = NoteCategory(name: "同名")
        let b = NoteCategory(name: "同名")
        let child = NoteCategory(name: "子分类", parentID: a.id)
        let note = NoteItem(fileURL: root.appendingPathComponent("旧入口.md"), categoryID: child.id)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let original = try encoder.encode(NotesLibraryData(files: [note], categories: [child,a,b]))
        try original.write(to: json)
        let lib = NotesLibrary(fileURL: json)
        await lib.load()
        #expect(lib.categoriesByID[child.id]?.parentID == a.id)
        #expect(lib.categoriesByID[b.id]?.name == "同名")
        #expect(lib.filesByID[note.id] == note)
        #expect(await lib.saveCategory(id: nil, parentID: nil, name: "同名", icon: "folder", colorHex: nil) == nil)
        let other = try #require(await lib.saveCategory(id: nil, parentID: nil, name: "其他", icon: "folder", colorHex: nil))
        #expect(await lib.saveCategory(id: other, parentID: nil, name: "同名", icon: "folder", colorHex: nil) == nil)
        #expect(await lib.saveCategory(id: nil, parentID: b.id, name: "子分类", icon: "folder", colorHex: nil) != nil)
        #expect(await lib.move(note.id, to: a.id))
        #expect(await lib.move(note.id, to: b.id))
        #expect(await lib.move(note.id, to: UUID()) == false)
        let reloaded = NotesLibrary(fileURL: json)
        await reloaded.load()
        #expect(reloaded.filesByID[note.id]?.categoryID == b.id)
        #expect(try Data(contentsOf: json) == original)
    }

    @Test func failedMigrationCanRetryAfterLegacyDataIsCorrected() async throws {
        let root = try temporaryImportDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let json = root.appendingPathComponent("notes.json")
        let invalid = #"{"files":[],"categories":"invalid"}"#
        try invalid.write(to: json, atomically: true, encoding: .utf8)
        let lib = NotesLibrary(fileURL: json)
        await lib.load()
        #expect(!lib.isLoaded)
        #expect(try String(contentsOf: json, encoding: .utf8) == invalid)
        try #"{"files":[],"categories":[]}"#.write(to: json, atomically: true, encoding: .utf8)
        await lib.load()
        #expect(lib.isLoaded)
    }

    private func temporaryImportDirectory() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root.resolvingSymlinksInPath().standardizedFileURL
    }

    @Test func capabilityMatchingUsesCompleteSuffixes() {
        let extensions = [".md", ".txt", ".gitignore"]
        #expect(NotesWindowLauncher.supports(URL(fileURLWithPath: "/tmp/中文.MD"), extensions: extensions))
        #expect(NotesWindowLauncher.supports(URL(fileURLWithPath: "/tmp/.gitignore"), extensions: extensions))
        #expect(!NotesWindowLauncher.supports(URL(fileURLWithPath: "/tmp/report.pdf"), extensions: extensions))
    }
}
