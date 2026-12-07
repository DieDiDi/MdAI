import Foundation
import Testing
import MdAICore
@testable import NotesManagerFeature

@Suite
struct NotesPackagerTests {
    @Test func copiesNestedEmptyAndUnclassifiedEntriesWithoutOverwritingNames() throws {
        let root = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let manager = FileManager.default
        let inputsA = root.appendingPathComponent("A")
        let inputsB = root.appendingPathComponent("B")
        for directory in [inputsA, inputsB] {
            try manager.createDirectory(at: directory, withIntermediateDirectories: false)
        }
        let first = inputsA.appendingPathComponent("笔记.md")
        let second = inputsB.appendingPathComponent("笔记.md")
        let unclassified = root.appendingPathComponent("附件.bin")
        let nested = root.appendingPathComponent("详细记录.md")
        let firstContent = Data("# 一\n".utf8)
        let secondContent = Data("# 二\n".utf8)
        let attachmentContent = Data([0, 128, 255])
        try firstContent.write(to: first)
        try secondContent.write(to: second)
        try attachmentContent.write(to: unclassified)
        try secondContent.write(to: nested)
        let parent = NoteCategory(name: "资料")
        let child = NoteCategory(name: "项目/一", parentID: parent.id)
        let empty = NoteCategory(name: "笔记.md", parentID: parent.id)
        let data = NotesLibraryData(files: [
            NoteItem(fileURL: first, categoryID: parent.id), NoteItem(fileURL: second, categoryID: parent.id),
            NoteItem(fileURL: unclassified), NoteItem(fileURL: nested, categoryID: child.id),
        ], categories: [child, empty, parent])
        let output = root.appendingPathComponent("打包副本")

        let result = try NotesPackager.write(data, to: output)

        #expect(result.files == 4)
        #expect(result.categories == 3)
        #expect(result.renamed == 3)
        #expect(try manager.contentsOfDirectory(atPath: output.appendingPathComponent("资料/笔记.md").path).isEmpty)
        #expect(try Data(contentsOf: output.appendingPathComponent("资料/笔记 (2).md")) == firstContent)
        #expect(try Data(contentsOf: output.appendingPathComponent("资料/笔记 (3).md")) == secondContent)
        #expect(try Data(contentsOf: output.appendingPathComponent("资料/项目-一/详细记录.md")) == secondContent)
        #expect(try Data(contentsOf: output.appendingPathComponent("附件.bin")) == attachmentContent)
        #expect(try Data(contentsOf: first) == firstContent)
        #expect(try Data(contentsOf: second) == secondContent)
    }

    @Test func reportsMissingFilesAndLeavesNoPartialOutputOrOverwrittenDestination() throws {
        let root = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let manager = FileManager.default
        let original = root.appendingPathComponent("A.md")
        let missing = root.appendingPathComponent("Z.md")
        let stageDestination = root.appendingPathComponent("打包副本")
        try Data("原内容".utf8).write(to: original)
        let data = NotesLibraryData(files: [NoteItem(fileURL: original), NoteItem(fileURL: missing)])

        do {
            _ = try NotesPackager.write(data, to: stageDestination)
            Issue.record("应当报告缺失的文件。")
        } catch {
            #expect(error.localizedDescription.contains(missing.path))
        }
        #expect(try manager.contentsOfDirectory(atPath: root.path) == ["A.md"])

        try manager.createDirectory(at: stageDestination, withIntermediateDirectories: false)
        let keep = stageDestination.appendingPathComponent("已有文件.md")
        let content = Data("须保留".utf8)
        try content.write(to: keep)
        #expect(throws: NotesPackageError.self) {
            try NotesPackager.write(NotesLibraryData(files: [NoteItem(fileURL: original)]), to: stageDestination)
        }
        #expect(try manager.contentsOfDirectory(atPath: stageDestination.path) == ["已有文件.md"])
        #expect(try Data(contentsOf: keep) == content)
    }

    private func temporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        return directory
    }
}
