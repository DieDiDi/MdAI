import Foundation

enum WorkspaceFiles {
    static let manager = FileManager.default
    static let extensions = ["md", "markdown", "mdx"]

    static func relative(_ file: URL, in root: URL) throws -> String {
        let prefix = root.standardizedFileURL.path + "/"
        let path = file.resolvingSymlinksInPath().standardizedFileURL.path
        guard path.hasPrefix(prefix), path == file.standardizedFileURL.path,
              !path.dropFirst(prefix.count).hasPrefix(".mdai/") else {
            throw NotesIndexError("文件不在当前工作目录内。")
        }
        return String(path.dropFirst(prefix.count))
    }

    static func index(_ root: URL) throws -> NotesIndex {
        guard try root.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
            throw NotesIndexError("工作目录不存在。")
        }
        let meta = root.appendingPathComponent(".mdai", isDirectory: true)
        let url = meta.appendingPathComponent("library.sqlite")
        for item in [meta, url] where (try? manager.destinationOfSymbolicLink(atPath: item.path)) != nil {
            throw NotesIndexError("工作目录索引不能是符号链接。")
        }
        return NotesIndex(legacyURL: url, workspace: root)
    }

    static func noteName(_ input: String, extension ext: String) throws -> String {
        let name = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let stem = !ext.isEmpty && name.lowercased().hasSuffix("." + ext.lowercased()) ?
            String(name.dropLast(ext.count + 1)) : name
        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: #"/\:*?"<>|"#))
        let reserved = ["CON", "PRN", "AUX", "NUL"] + (1...9).flatMap { ["COM\($0)", "LPT\($0)"] }
        guard !stem.isEmpty, stem.first != ".", stem.last != ".", stem.last != " ",
              !reserved.contains(stem.components(separatedBy: ".")[0].uppercased()),
              stem.rangeOfCharacter(from: invalid) == nil else {
            throw NotesIndexError("请输入有效的文件名。")
        }
        return ext.isEmpty ? stem : stem + "." + ext
    }

    static func unique(_ name: String, at directory: URL) -> URL {
        let first = directory.appendingPathComponent(name)
        let ext = first.pathExtension
        let base = first.deletingPathExtension().lastPathComponent
        var target = first
        var number = 2
        while (try? manager.attributesOfItem(atPath: target.path)) != nil {
            let suffix = ext.isEmpty ? "" : "." + ext
            target = directory.appendingPathComponent("\(base) (\(number))\(suffix)")
            number += 1
        }
        return target
    }

    static func copy(_ scan: NotesImportScan, into root: URL, created: inout [URL]) throws -> NotesImportScan {
        let attachments = WorkspaceAttachments(root: root)
        var notes: [(URL, URL)] = []
        func materialize(_ entry: NotesImportScan.Entry, directory: URL) throws -> NotesImportScan.Entry {
            switch entry {
            case .file(let source):
                if (try? relative(source, in: root)) != nil { return .file(source) }
                let target = unique(source.lastPathComponent, at: directory)
                try manager.copyItem(at: source, to: target)
                created.append(target)
                attachments.copies[source.path] = target
                if extensions.contains(source.pathExtension.lowercased()) { notes.append((source, target)) }
                return .file(target)
            case .folder(let name, let entries):
                let target = unique(name, at: directory)
                try manager.createDirectory(at: target, withIntermediateDirectories: false)
                created.append(target)
                return .folder(target.lastPathComponent, try entries.map { try materialize($0, directory: target) })
            }
        }
        let entries = try scan.entries.map { try materialize($0, directory: root) }
        for (source, target) in notes { try attachments.rewrite(source, at: target, created: &created) }
        return NotesImportScan(entries: entries, skipped: scan.skipped)
    }

    static func discover(_ directory: URL, known: Set<String>) throws -> [NotesImportScan.Entry] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
        return try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys),
                                               options: []).compactMap { file in
            let flags = try file.resourceValues(forKeys: keys)
            if flags.isSymbolicLink == true { return nil }
            if flags.isDirectory == true {
                guard ![".mdai", ".git", "node_modules"].contains(file.lastPathComponent), flags.isPackage != true else { return nil }
                let children = try discover(file, known: known)
                return children.isEmpty ? nil : .folder(file.lastPathComponent, children)
            }
            guard flags.isRegularFile == true, extensions.contains(file.pathExtension.lowercased()),
                  !known.contains(file.path) else { return nil }
            return .file(file)
        }
    }
}
