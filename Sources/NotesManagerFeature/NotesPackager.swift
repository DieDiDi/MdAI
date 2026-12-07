import Foundation

struct NotesPackageResult: Sendable {
    var files = 0
    var categories = 0
    var renamed = 0
}

struct NotesPackageError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum NotesPackager {
    static func checkDestination(_ destination: URL) throws {
        guard destination.isFileURL, !destination.lastPathComponent.isEmpty else {
            throw NotesPackageError(message: "请选择新文件夹的位置和名称。")
        }
        if (try? FileManager.default.attributesOfItem(atPath: destination.path)) != nil {
            throw NotesPackageError(message: "「\(destination.lastPathComponent)」已存在，请另选名称或位置。")
        }
    }

    static func write(_ data: NotesLibraryData, to destination: URL) throws -> NotesPackageResult {
        let destination = destination.standardizedFileURL
        try checkDestination(destination)
        let manager = FileManager.default
        let staging = destination.deletingLastPathComponent()
            .appendingPathComponent(".mdai-package-\(UUID().uuidString)", isDirectory: true)
        try manager.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? manager.removeItem(at: staging) }

        let categories = Dictionary(grouping: data.categories, by: \.parentID)
        let files = Dictionary(grouping: data.files, by: \.categoryID)
        var pending: [(parent: UUID?, directory: URL)] = [(nil, staging)]
        var visited = Set<UUID>()
        var result = NotesPackageResult()
        while let (parent, directory) = pending.popLast() {
            var names = PackageNames()
            for category in (categories[parent] ?? []).sorted(by: {
                ($0.sortOrder, $0.id.uuidString) < ($1.sortOrder, $1.id.uuidString)
            }) {
                guard visited.insert(category.id).inserted else { throw invalidHierarchy }
                let name = names.reserve(category.name, isDirectory: true)
                let child = directory.appendingPathComponent(name, isDirectory: true)
                try manager.createDirectory(at: child, withIntermediateDirectories: false)
                pending.append((category.id, child))
                result.categories += 1
                if name != category.name { result.renamed += 1 }
            }
            for file in (files[parent] ?? []).sorted(by: { $0.fileURL.path < $1.fileURL.path }) {
                let name = names.reserve(file.name, isDirectory: false)
                do {
                    let source = file.fileURL.resolvingSymlinksInPath()
                    guard source.isFileURL, try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                        throw NotesPackageError(message: "该路径没有可复制的普通文件。")
                    }
                    try manager.copyItem(at: source, to: directory.appendingPathComponent(name, isDirectory: false))
                } catch {
                    throw NotesPackageError(message: "无法复制「\(file.name)」。\n\(file.fileURL.path)\n\(error.localizedDescription)")
                }
                result.files += 1
                if name != file.name { result.renamed += 1 }
            }
        }
        guard result.categories == data.categories.count, result.files == data.files.count else { throw invalidHierarchy }
        // Staging is on the destination volume. FileManager refuses to replace an existing destination.
        try manager.moveItem(at: staging, to: destination)
        return result
    }

    private static var invalidHierarchy: NotesPackageError {
        NotesPackageError(message: "笔记库里存在无法解析的分类层级，无法完整打包。")
    }
}

private struct PackageNames {
    private var used = Set<String>()
    private var suffixes: [String: Int] = [:]
    private static let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/:"))

    mutating func reserve(_ original: String, isDirectory: Bool) -> String {
        let cleaned = original.components(separatedBy: Self.invalid).joined(separator: "-")
        let name = ["", ".", ".."].contains(cleaned) ? (isDirectory ? "未命名分类" : "未命名文件") : cleaned
        let ext = isDirectory ? "" : (name as NSString).pathExtension
        let stem = ext.isEmpty ? name : (name as NSString).deletingPathExtension
        let key = comparisonKey(name)
        var number = suffixes[key, default: 1]
        while true {
            let suffix = number == 1 ? "" : " (\(number))"
            let extensionPart = ext.isEmpty ? "" : prefix("." + ext, bytes: 254 - suffix.utf8.count)
            let tail = suffix + extensionPart
            let prefixPart = prefix(stem, bytes: 255 - tail.utf8.count)
            let candidate = (prefixPart.isEmpty ? "_" : prefixPart) + tail
            number += 1
            if used.insert(comparisonKey(candidate)).inserted {
                suffixes[key] = number
                return candidate
            }
        }
    }

    private func comparisonKey(_ name: String) -> String {
        name.folding(options: .caseInsensitive, locale: Locale(identifier: "en_US_POSIX"))
    }

    private func prefix(_ value: String, bytes: Int) -> String {
        var remaining = bytes
        return String(value.prefix { character in
            let count = String(character).utf8.count
            guard count <= remaining else { return false }
            remaining -= count
            return true
        })
    }
}
