import Foundation
import Testing
@testable import NotesManagerFeature

@Suite @MainActor struct WorkspaceTests {
    @Test func migrationAndDirectoryCopyPreserveIndependentNotes() async throws {
        let manager = FileManager.default
        let scratch = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? manager.removeItem(at: scratch) }
        let source = scratch.appendingPathComponent("Original")
        let root = scratch.appendingPathComponent("Workspace")
        for folder in [source, root] { try manager.createDirectory(at: folder, withIntermediateDirectories: true) }
        let original = source.appendingPathComponent("会议.md")
        try Data("# 原件".utf8).write(to: original)
        let library = NotesLibrary(fileURL: scratch.appendingPathComponent("old.json"))
        await library.load()
        let category = try #require(await library.saveCategory(id: nil, parentID: nil, name: "会议",
            icon: "star", colorHex: "#1971C2"))
        let empty = try #require(await library.saveCategory(id: nil, parentID: category, name: "空分类",
            icon: "archivebox", colorHex: nil))
        _ = await library.importEntries([original], to: category)
        await library.migrateLegacy(to: root)
        #expect(library.files.count == 1)
        #expect(library.categoriesByID[empty]?.parentID == category)
        let note = try #require(library.files.first)
        #expect(note.fileURL.deletingLastPathComponent().path == root.resolvingSymlinksInPath().path)
        let renamed = try #require(await library.rename(note.id, to: "周会"))
        try Data("# 修改".utf8).write(to: renamed)
        await library.migrateLegacy(to: root)
        #expect(library.files.map(\.name) == ["周会.md"])
        let result = try #require(await library.importEntries([original], to: category))
        #expect(result.addedFiles == 1)
        let duplicate = try #require(await library.importEntries([original], to: category))
        #expect(duplicate.addedFiles == 1)
        #expect(library.files.contains { $0.name == "会议 (2).md" })
        let created = try #require(await library.createNote(named: "新建", category: category))
        let createdItem = try #require(library.files.first { $0.fileURL == created })
        await library.remove(createdItem.id)
        #expect(library.filesByID[createdItem.id]?.categoryID == nil)
        #expect(manager.fileExists(atPath: created.path))
        #expect(try String(contentsOf: original, encoding: .utf8) == "# 原件")
        let moved = scratch.appendingPathComponent("Other workstation")
        try manager.copyItem(at: root, to: moved)
        let fresh = NotesLibrary(fileURL: scratch.appendingPathComponent("new.json"))
        await fresh.openWorkspace(moved)
        #expect(fresh.files.count == 4)
        #expect(fresh.categoriesByID[category]?.colorHex == "#1971C2")
        #expect(fresh.categoriesByID[empty]?.parentID == category)
        let opened = try #require(fresh.filesByID[note.id]?.fileURL)
        #expect(try String(contentsOf: opened, encoding: .utf8) == "# 修改")
        let backend = Process()
        let project = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        backend.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        backend.arguments = ["node", "-e", """
            const assert = require('node:assert/strict');
            const { readFileSync } = require('node:fs');
            const { openWorkspace } = require(process.argv[1]);
            const workspace = openWorkspace(process.argv[2]);
            const note = workspace.note(process.argv[3]);
            assert.equal(readFileSync(note.path, 'utf8'), '# 修改');
            const category = workspace.snapshot().categories.find(item => item.id === note.categoryId);
            assert.equal(category.color, '#1971C2');
            workspace.saveCategory({ parentId: category.id, name: '桌面端新增' });
            workspace.close();
            """, project.appendingPathComponent("Desktop/workspace-library.cjs").path,
            moved.path, note.id.uuidString]
        try backend.run()
        backend.waitUntilExit()
        try #require(backend.terminationStatus == 0)
        await fresh.openWorkspace(moved)
        #expect(fresh.categories.contains { $0.name == "桌面端新增" && $0.parentID == category })
        try manager.removeItem(at: opened)
        try Data("# 外部添加".utf8).write(to: moved.appendingPathComponent("外部.md"))
        await fresh.openWorkspace(moved)
        #expect(fresh.filesByID[note.id] == nil)
        #expect(fresh.files.contains { $0.name == "外部.md" })
        await library.openWorkspace(nil)
        #expect(library.files.first?.fileURL.path == original.resolvingSymlinksInPath().path)
    }
}
