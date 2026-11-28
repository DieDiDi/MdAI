import Combine
import Foundation
import MdAICore

enum NotesPluginSlot: String, CaseIterable {
    case left = "notes.sidebar.left"
    case right = "notes.sidebar.right"
}

enum NotesPluginPermission: String, Codable, Hashable {
    case createNote = "notes.create"
    case readSelection = "notes.readSelection"
    case replaceSelection = "notes.replaceSelection"
    case readActiveDocument = "notes.readActive"
}

struct NotesPluginServiceSpec: Codable, Equatable {
    let runtime: String
    let entry: String
}

struct NotesPlugin: Identifiable, Equatable {
    let id: String
    let name: String
    let slot: NotesPluginSlot
    let icon: String
    let iconURL: URL?
    let darkIconURL: URL?
    let preferredWidth: Double
    let directory: URL
    let entry: String
    let permissions: Set<NotesPluginPermission>
    let service: NotesPluginServiceSpec?

    var localEntryURL: URL? {
        guard service == nil else { return nil }
        return Self.childFile(entry, of: directory, extensions: ["html"])
    }

    var serviceEntryURL: URL? {
        guard let service else { return nil }
        return Self.childFile(service.entry, of: directory, extensions: ["js", "mjs"])
    }

    private struct Manifest: Decodable {
        let id: String?
        let name: String?
        let apiVersion: Int
        let slot: String?
        let icon: String?
        let iconAsset: IconAssetPath?
        let iconAssetDark: IconAssetPath?
        let preferredWidth: Double?
        let entry: String
        let permissions: Set<NotesPluginPermission>?
        let service: NotesPluginServiceSpec?
    }

    private struct IconAssetPath: Decodable {
        let value: String?

        init(from decoder: Decoder) throws {
            value = try? decoder.singleValueContainer().decode(String.self)
        }
    }

    static func read(directory url: URL, legacyScripts: Bool = false) throws -> NotesPlugin {
        let directory = url.resolvingSymlinksInPath().standardizedFileURL
        guard url.isFileURL,
              let manifestURL = childFile("manifest.json", of: directory, extensions: ["json"]) else {
            throw NotesPluginCatalogError("找不到可读取的 manifest.json。")
        }
        let manifest: Manifest
        do {
            manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: manifestURL))
        } catch {
            throw NotesPluginCatalogError("manifest.json 格式无效。\(error.localizedDescription)")
        }
        guard manifest.apiVersion == 1 else {
            throw NotesPluginCatalogError("此插件要求接口版本 \(manifest.apiVersion)，当前支持版本 1。")
        }
        guard let slot = NotesPluginSlot(rawValue: manifest.slot ?? NotesPluginSlot.right.rawValue) else {
            throw NotesPluginCatalogError("插件侧栏位置无效，请使用 notes.sidebar.left 或 notes.sidebar.right。")
        }
        guard let id = manifest.id ?? (legacyScripts ? "notes-scripts" : nil),
              id.range(of: "^[a-z0-9][a-z0-9._-]{0,127}\\z", options: .regularExpression) != nil else {
            throw NotesPluginCatalogError("插件 ID 需要以小写字母或数字开头，可包含小写字母、数字、点、连字符和下划线。")
        }
        guard let name = trimmed(manifest.name) ?? (legacyScripts ? "笔记脚本" : nil) else {
            throw NotesPluginCatalogError("插件需要提供名称。")
        }
        if let service = manifest.service {
            guard service.runtime == "node" else {
                throw NotesPluginCatalogError("目前支持使用 Node.js 运行插件服务。")
            }
            guard childFile(service.entry, of: directory, extensions: ["js", "mjs"]) != nil else {
                throw NotesPluginCatalogError("服务入口必须是插件目录内可读取的 JavaScript 文件。")
            }
            guard validServiceRoute(manifest.entry) else {
                throw NotesPluginCatalogError("界面入口必须是本地服务内的绝对路径，例如 / 或 /panel。")
            }
        } else if childFile(manifest.entry, of: directory, extensions: ["html"]) == nil {
            throw NotesPluginCatalogError("界面入口必须是插件目录内可读取的 HTML 文件。")
        }

        // The old script loader implicitly granted these operations to the chosen script folder.
        let legacyPermissions: Set<NotesPluginPermission> = legacyScripts
            ? [.createNote, .readSelection, .replaceSelection] : []
        let iconURL = manifest.iconAsset?.value.flatMap {
            childFile($0, of: directory, extensions: ["png", "pdf", "svg"])
        }
        let darkIconURL = manifest.iconAssetDark?.value.flatMap {
            childFile($0, of: directory, extensions: ["png", "pdf", "svg"])
        }
        return NotesPlugin(id: id, name: name, slot: slot, icon: trimmed(manifest.icon) ?? "puzzlepiece.extension",
                           iconURL: iconURL, darkIconURL: darkIconURL,
                           preferredWidth: min(640, max(195, manifest.preferredWidth ?? 225)),
                           directory: directory, entry: manifest.entry,
                           permissions: manifest.permissions ?? legacyPermissions, service: manifest.service)
    }

    private static func trimmed(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }

    private static func childFile(_ path: String, of directory: URL, extensions: Set<String>) -> URL? {
        guard !path.hasPrefix("/"), !path.hasPrefix("~"), !path.contains("\\"),
              path.rangeOfCharacter(from: .controlCharacters) == nil,
              path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({
                  !$0.isEmpty && $0 != "." && $0 != ".."
              }) else { return nil }
        let file = directory.appendingPathComponent(path).resolvingSymlinksInPath().standardizedFileURL
        guard file.pathComponents.starts(with: directory.pathComponents),
              extensions.contains(file.pathExtension.lowercased()),
              (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
              FileManager.default.isReadableFile(atPath: file.path) else { return nil }
        return file
    }

    private static func validServiceRoute(_ path: String) -> Bool {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
              let parts = URLComponents(string: path), parts.scheme == nil, parts.host == nil,
              parts.query == nil, parts.fragment == nil, parts.path == path,
              path.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
        return !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
    }
}

struct NotesPluginCatalogError: LocalizedError {
    let message: String

    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct NotesPluginProblem: Identifiable, Equatable {
    let directory: URL
    let message: String
    var id: URL { directory }
}

@MainActor
final class NotesPluginCatalog: ObservableObject {
    private static let directoriesKey = "notes.registeredPluginDirectories"
    private static let legacyScriptsKey = "notes.scriptsPluginDirectory"
    private let defaults: UserDefaults
    private let resourcesDirectory: URL?

    let userDirectory: URL
    @Published private(set) var plugins: [NotesPlugin] = []
    @Published private(set) var problems: [NotesPluginProblem] = []
    @Published private(set) var registeredDirectories: [URL] = []

    init(defaults: UserDefaults = .standard,
         userDirectory: URL? = nil,
         resourcesDirectory: URL? = Bundle.main.resourceURL) {
        self.defaults = defaults
        self.userDirectory = userDirectory ?? NotesPaths.applicationSupport.appendingPathComponent("Plugins", isDirectory: true)
        self.resourcesDirectory = resourcesDirectory
    }

    func refresh() {
        let legacy = defaults.url(forKey: Self.legacyScriptsKey).map(canonicalDirectory)
        let linked = defaults.stringArray(forKey: Self.directoriesKey)?.map {
            canonicalDirectory(URL(fileURLWithPath: $0, isDirectory: true))
        } ?? []
        var seen: Set<URL> = []
        registeredDirectories = ([legacy].compactMap { $0 } + linked).reversed()
            .filter { seen.insert($0).inserted }.reversed()

        var candidates: [(url: URL, legacy: Bool)] = []
        if let resourcesDirectory {
            let oldBundle = resourcesDirectory.appendingPathComponent("NotesScripts", isDirectory: true)
            if FileManager.default.fileExists(atPath: oldBundle.path) {
                candidates.append((oldBundle, true))
            }
            candidates += children(of: resourcesDirectory.appendingPathComponent("Plugins", isDirectory: true),
                                   legacyBuiltIn: true)
        }
        candidates += children(of: userDirectory)
        candidates += registeredDirectories.map { ($0, $0 == legacy) }

        var pluginsByID: [String: NotesPlugin] = [:]
        var errorsByDirectory: [URL: NotesPluginProblem] = [:]
        for (url, isLegacy) in candidates {
            let folder = canonicalDirectory(url)
            do {
                let plugin = try NotesPlugin.read(directory: folder, legacyScripts: isLegacy)
                pluginsByID[plugin.id] = plugin
                errorsByDirectory.removeValue(forKey: folder)
            } catch {
                errorsByDirectory[folder] = NotesPluginProblem(directory: folder, message: error.localizedDescription)
            }
        }
        plugins = pluginsByID.values.sorted {
            let comparison = $0.name.localizedStandardCompare($1.name)
            return comparison == .orderedSame ? $0.id < $1.id : comparison == .orderedAscending
        }
        problems = errorsByDirectory.values.sorted { $0.directory.path < $1.directory.path }
    }

    func importDirectory(_ url: URL) throws {
        let directory = canonicalDirectory(url)
        let legacy = defaults.url(forKey: Self.legacyScriptsKey).map(canonicalDirectory)
        _ = try NotesPlugin.read(directory: directory, legacyScripts: directory == legacy)
        let paths = defaults.stringArray(forKey: Self.directoriesKey) ?? []
        defaults.set(paths.filter { $0 != directory.path } + [directory.path], forKey: Self.directoriesKey)
        refresh()
    }

    func removeDirectory(_ url: URL) {
        let directory = canonicalDirectory(url)
        let paths = defaults.stringArray(forKey: Self.directoriesKey) ?? []
        defaults.set(paths.filter { $0 != directory.path }, forKey: Self.directoriesKey)
        if defaults.url(forKey: Self.legacyScriptsKey).map(canonicalDirectory) == directory {
            defaults.removeObject(forKey: Self.legacyScriptsKey)
        }
        refresh()
    }

    private func canonicalDirectory(_ url: URL) -> URL {
        url.resolvingSymlinksInPath().standardizedFileURL
    }

    private func children(of directory: URL, legacyBuiltIn: Bool = false) -> [(URL, Bool)] {
        let children = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil,
                                                                    options: .skipsHiddenFiles)) ?? []
        return children.sorted { $0.path < $1.path }.compactMap { child in
            guard FileManager.default.fileExists(atPath: child.appendingPathComponent("manifest.json").path) else {
                return nil
            }
            return (child, legacyBuiltIn && child.lastPathComponent == "NotesScripts")
        }
    }
}
