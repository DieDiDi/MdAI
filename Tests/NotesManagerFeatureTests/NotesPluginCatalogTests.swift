import Foundation
import Testing
@testable import NotesManagerFeature

struct NotesPluginCatalogTests {
    @Test func readsExplicitSidebarSlots() throws {
        let slots: [(String, NotesPluginSlot)] = [
            ("notes.sidebar.left", .left),
            ("notes.sidebar.right", .right),
        ]
        for (slot, expected) in slots {
            try withPlugin(slot: slot) { directory in
                let plugin = try NotesPlugin.read(directory: directory)
                #expect(plugin.slot == expected)
            }
        }
    }

    @Test func defaultsToTheRightSidebarWhenSlotIsMissing() throws {
        try withPlugin { directory in
            let plugin = try NotesPlugin.read(directory: directory)
            #expect(plugin.slot == .right)
        }
    }

    @Test func rejectsAnUnsupportedSidebarSlot() throws {
        try withPlugin(slot: "notes.sidebar.bottom") { directory in
            #expect(throws: NotesPluginCatalogError.self) {
                try NotesPlugin.read(directory: directory)
            }
        }
    }

    private func withPlugin(slot: String? = nil, body: (URL) throws -> Void) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }

        var manifest: [String: Any] = [
            "apiVersion": 1,
            "id": "fixture-plugin",
            "name": "Fixture Plugin",
            "entry": "index.html",
        ]
        if let slot { manifest["slot"] = slot }
        try JSONSerialization.data(withJSONObject: manifest)
            .write(to: directory.appendingPathComponent("manifest.json"))
        try Data().write(to: directory.appendingPathComponent("index.html"))
        try body(directory)
    }
}
