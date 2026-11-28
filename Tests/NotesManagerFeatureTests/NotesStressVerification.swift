import Foundation
import Testing
@testable import NotesManagerFeature

@Suite @MainActor struct NotesStressVerification {
    @Test func importLargeTreeWhileMainActorIsActive() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let folder = root.appendingPathComponent("批量测试")
        try await Task.detached {
            for n in 0..<50 {
                let sub = folder.appendingPathComponent("章节\(n)")
                try FileManager.default.createDirectory(at: sub, withIntermediateDirectories: true)
                for i in 0..<100 { try Data().write(to: sub.appendingPathComponent("\(i).md")) }
            }
        }.value
        let lib = NotesLibrary(fileURL: root.appendingPathComponent("notes.json"))
        await lib.load()
        let clock = ContinuousClock()
        let start = clock.now
        var ticks = 0
        var previous = start
        var longest = Duration.zero
        let observer = Task { @MainActor in
            while !Task.isCancelled {
                try await Task.sleep(for: .milliseconds(10))
                longest = max(longest, previous.duration(to: clock.now))
                previous = clock.now
                ticks += 1
            }
        }
        let result = await lib.importEntries([folder], to: nil)
        observer.cancel()
        let duration = start.duration(to: clock.now)
        print("Import 5000 files: \(duration), main actor ticks: \(ticks), longest sampled interval: \(longest)")
        #expect(result?.addedFiles == 5000)
        #expect(result?.createdCategories == 51)
        #expect(ticks > 0)
        let other = NotesLibrary(fileURL: root.appendingPathComponent("notes.json"))
        await other.load()
        #expect(other.filesByID.count == 5000)
    }
}
