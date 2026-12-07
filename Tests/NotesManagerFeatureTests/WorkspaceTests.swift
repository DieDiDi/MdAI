import AppKit
import SwiftUI
import Testing
@testable import NotesManagerFeature

@Suite @MainActor struct WorkspaceTests {
    @Test func sidebarReplacesRowsWhenSwitchingWorkspaces() async throws {
        let manager = FileManager.default
        let scratch = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? manager.removeItem(at: scratch) }
        let first = scratch.appendingPathComponent("First")
        let empty = scratch.appendingPathComponent("Empty")
        let second = scratch.appendingPathComponent("Second")
        for folder in [first, empty, second] {
            try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        try Data("# First".utf8).write(to: first.appendingPathComponent("first.md"))
        try Data("# Second".utf8).write(to: second.appendingPathComponent("second.md"))

        let library = NotesLibrary(fileURL: scratch.appendingPathComponent("old.json"))
        let sidebar = NotesFileSidebar(library: library, isVisible: true, selectedCategory: .constant(nil),
            activeFile: nil, importing: false, importFeedback: nil, onOpen: { _ in }, onAdd: { _, _ in },
            onDrop: { _, _ in false }, onWorkspace: { _ in }, onFileAction: { _ in })
        func outline() -> NotesOutline {
            NotesOutline(sidebar: sidebar, categorySameLevelOnly: false, revision: library.revision)
        }
        let coordinator = outline().makeCoordinator()
        let tree = NSOutlineView()
        let column = NSTableColumn(identifier: .init("notes"))
        tree.addTableColumn(column)
        tree.outlineTableColumn = column
        tree.dataSource = coordinator
        tree.delegate = coordinator

        await library.openWorkspace(first)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 1)
        await library.openWorkspace(empty)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 0)
        await library.openWorkspace(second)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 1)
        let row = try #require(tree.item(atRow: 0))
        let cell = coordinator.outlineView(tree, viewFor: column, item: row) as? NSTableCellView
        #expect(cell?.textField?.stringValue == "second.md")
        try manager.removeItem(at: second.appendingPathComponent("second.md"))
        await library.openWorkspace(second)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 0)
        await library.openWorkspace(first)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 1)
        await library.openWorkspace(nil)
        coordinator.update(outline(), tree)
        #expect(tree.numberOfRows == 0)
    }

    @Test func importsAttachmentsAndRewritesOnlyTheWorkspaceCopy() async throws {
        let manager = FileManager.default
        let scratch = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? manager.removeItem(at: scratch) }
        let source = scratch.appendingPathComponent("Original")
        let root = scratch.appendingPathComponent("Workspace")
        for folder in [source, root] { try manager.createDirectory(at: folder, withIntermediateDirectories: true) }
        let original = source.appendingPathComponent("note.md")
        let text = "![图](<图 1.png>)\r\n[原文][pdf]\r\n[pdf]: notes.pdf#page=2\r\n`[示例](code.txt)`"
        try Data(text.utf8).write(to: original)
        for name in ["图 1.png", "notes.pdf", "code.txt"] {
            try Data(name.utf8).write(to: source.appendingPathComponent(name))
        }
        let library = NotesLibrary(fileURL: scratch.appendingPathComponent("old.json"))
        await library.load()
        await library.openWorkspace(root)
        let result = try #require(await library.importEntries([original], to: nil))
        #expect(result.addedFiles == 1)
        #expect(try String(contentsOf: original, encoding: .utf8) == text)
        try manager.removeItem(at: source)
        let moved = scratch.appendingPathComponent("Moved")
        try manager.moveItem(at: root, to: moved)
        let rewritten = try String(contentsOf: moved.appendingPathComponent("note.md"), encoding: .utf8)
        #expect(rewritten == "![图](<note.assets/%E5%9B%BE%201.png>)\r\n[原文][pdf]\r\n[pdf]: note.assets/notes.pdf#page=2\r\n`[示例](code.txt)`")
        let assets = moved.appendingPathComponent("note.assets")
        #expect(try manager.contentsOfDirectory(atPath: assets.path).sorted() == ["notes.pdf", "图 1.png"])
        for name in ["图 1.png", "notes.pdf"] {
            #expect(try String(contentsOf: assets.appendingPathComponent(name), encoding: .utf8) == name)
        }
    }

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
