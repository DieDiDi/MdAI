import Foundation

/// 笔记分类节点。
public struct NoteCategory: Identifiable, Codable, Hashable, Sendable {
    public let id: UUID
    public var name: String
    public var parentID: UUID?
    public var icon: String
    public var colorHex: String?
    public var sortOrder: Int
    public var createdAt: Date
    public var updatedAt: Date

    public init(
        id: UUID = UUID(),
        name: String,
        parentID: UUID? = nil,
        icon: String = "folder",
        colorHex: String? = nil,
        sortOrder: Int = 0,
        createdAt: Date = Date(),
        updatedAt: Date = Date()
    ) {
        self.id = id
        self.name = name
        self.parentID = parentID
        self.icon = icon
        self.colorHex = colorHex
        self.sortOrder = sortOrder
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}
