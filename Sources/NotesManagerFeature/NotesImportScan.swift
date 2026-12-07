import Foundation

struct NotesImportResult {
    var addedFiles = 0
    var createdCategoryIDs: Set<UUID> = []
    var createdCategories: Int { createdCategoryIDs.count }
    var duplicates = 0
    var skipped = 0
    var rootCategoryIDs: [UUID] = []
}

struct NotesImportScan: Sendable {
    indirect enum Entry: Sendable {
        case file(URL)
        case folder(String, [Entry])
    }

    var entries: [Entry]
    var skipped: Int

    private var excludedPath: String?

    init(entries: [Entry] = [], skipped: Int = 0) {
        self.entries = entries
        self.skipped = skipped
    }

    static func read(_ urls: [URL], excluding: URL? = nil) -> Self {
        var result = Self()
        result.excludedPath = excluding?.path
        result.entries = urls.compactMap { result.readEntry($0) }
        return result
    }

    private mutating func readEntry(_ url: URL) -> Entry? {
        guard url.isFileURL else {
            skipped += 1
            return nil
        }

        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .isPackageKey]
        do {
            let isLink = try url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == true
            let original = url.resolvingSymlinksInPath().standardizedFileURL
            if let excludedPath, original.path == excludedPath || original.path.hasPrefix(excludedPath + "/") {
                skipped += 1
                return nil
            }
            let values = try original.resourceValues(forKeys: keys)

            if values.isRegularFile == true {
                return .file(original)
            }
            if values.isDirectory == true, !isLink, values.isPackage != true {
                let children = try FileManager.default.contentsOfDirectory(
                    at: original, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles])
                    .sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
                return .folder(url.lastPathComponent, children.compactMap { readEntry($0) })
            }
        } catch {
            // Unreadable entries count as skipped, including directories that could not be listed.
        }
        skipped += 1
        return nil
    }
}
