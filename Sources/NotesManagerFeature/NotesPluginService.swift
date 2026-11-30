import AppKit
import Foundation
import MdAICore

@MainActor
final class NotesPluginService {
    private struct Identity: Equatable {
        let id: String
        let directory: URL
        let entry: URL
    }

    private struct Child {
        let identity: Identity
        let process: Process
        let input: Pipe
        let scratch: URL
        var origin: URL?

        func stop() {
            try? input.fileHandleForWriting.close()
            if process.isRunning { process.terminate() }
            try? FileManager.default.removeItem(at: scratch)
        }
    }

    private struct Ready: Decodable {
        let url: String
    }

    private struct LaunchError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private let failurePrefix = "插件服务"
    private let dataDirectory: URL?
    private var child: Child?
    private var starting: (identity: Identity, task: Task<URL, Error>)?
    private var generation = UUID()
    private var terminationObserver: NSObjectProtocol?

    init(dataDirectory: URL? = nil) {
        self.dataDirectory = dataDirectory
        terminationObserver = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification,
                                                                    object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop() }
        }
    }

    deinit {
        if let terminationObserver { NotificationCenter.default.removeObserver(terminationObserver) }
        starting?.task.cancel()
        child?.stop()
    }

    /// Keeps the service alive across sidebar switches and interface reloads.
    func start(for plugin: NotesPlugin) async throws -> URL {
        guard plugin.service?.runtime == "node", let entry = plugin.serviceEntryURL else {
            throw LaunchError(message: "此插件没有可启动的 Node.js 服务。")
        }
        let identity = Identity(id: plugin.id, directory: plugin.directory, entry: entry)
        if let child, child.identity == identity, child.process.isRunning, let origin = child.origin { return origin }
        if let starting, starting.identity == identity { return try await starting.task.value }

        stop()
        let launchID = generation
        let task = Task {
            do {
                return try await begin(identity, launchID: launchID)
            } catch {
                if generation == launchID { stop() }
                throw error
            }
        }
        starting = (identity, task)
        defer {
            if generation == launchID { starting = nil }
        }
        return try await task.value
    }

    func stop() {
        generation = UUID()
        starting?.task.cancel()
        starting = nil
        child?.stop()
        child = nil
    }

    private func begin(_ identity: Identity, launchID: UUID) async throws -> URL {
        let runtime = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/MdAINotesRuntime.app")
        let bundledNode = identity.id == "notes-scripts" ? Bundle(url: runtime)?.executableURL : nil
        let node: URL
        if let bundledNode {
            node = bundledNode
        } else {
            node = try await Self.findNode()
        }
        try Task.checkCancellation()
        let files = FileManager.default
        let storage = dataDirectory ?? NotesPaths.applicationSupport.appendingPathComponent("PluginData", isDirectory: true)
        let profile = storage.appendingPathComponent(identity.id, isDirectory: true)
        let scratch = files.temporaryDirectory.appendingPathComponent("mdai-plugin-\(UUID().uuidString)", isDirectory: true)
        try files.createDirectory(at: profile, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try files.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])

        let readyFile = scratch.appendingPathComponent("ready.json")
        let logFile = scratch.appendingPathComponent("stderr.log")
        let process = Process()
        let input = Pipe()
        process.executableURL = node
        process.arguments = [identity.entry.path]
        process.currentDirectoryURL = identity.directory
        var env = ProcessInfo.processInfo.environment
        env["PMASTER_PLUGIN_READY_FILE"] = readyFile.path
        env["PMASTER_PLUGIN_DATA_DIR"] = profile.path
        env["PATH"] = Self.nodeDirectories().joined(separator: ":")
        env.removeValue(forKey: "ELECTRON_RUN_AS_NODE")
        if bundledNode != nil { env["ELECTRON_RUN_AS_NODE"] = "1" }
        process.environment = env
        process.standardInput = input
        process.standardOutput = FileHandle.nullDevice
        do {
            guard files.createFile(atPath: logFile.path, contents: nil) else {
                throw LaunchError(message: "无法创建插件服务日志。")
            }
            let log = try FileHandle(forWritingTo: logFile)
            defer { try? log.close() }
            process.standardError = log
            try process.run()
        } catch {
            try? input.fileHandleForWriting.close()
            try? files.removeItem(at: scratch)
            throw error
        }
        child = Child(identity: identity, process: process, input: input, scratch: scratch)

        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(15)
        while clock.now < deadline {
            try Task.checkCancellation()
            guard generation == launchID else { throw CancellationError() }
            guard process.isRunning else {
                throw errorReading(logFile, fallback: "\(failurePrefix)已退出（\(process.terminationStatus)）。")
            }
            if files.fileExists(atPath: readyFile.path) {
                let declared = try JSONDecoder().decode(Ready.self, from: Data(contentsOf: readyFile))
                guard let origin = Self.loopbackOrigin(declared.url) else {
                    throw LaunchError(message: "插件服务必须返回本机 HTTP 地址和有效端口。")
                }
                child?.origin = origin
                return origin
            }
            try await Task.sleep(for: .milliseconds(70))
        }
        throw errorReading(logFile, fallback: "\(failurePrefix)启动超时，请重载后重试。")
    }

    private func errorReading(_ url: URL, fallback: String) -> LaunchError {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return LaunchError(message: fallback) }
        defer { try? handle.close() }
        guard let end = try? handle.seekToEnd() else { return LaunchError(message: fallback) }
        try? handle.seek(toOffset: end > 2_048 ? end - 2_048 : 0)
        let text = (try? handle.read(upToCount: 2_048)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        let details = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return LaunchError(message: details.isEmpty ? fallback : fallback + "\n" + details)
    }

    private static func nodeDirectories() -> [String] {
        let environment = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let inherited = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        var seen = Set<String>()
        return (inherited + ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin", "\(home)/.volta/bin",
                             "\(home)/.asdf/shims", "/usr/bin", "/bin"])
            .filter { $0.hasPrefix("/") && seen.insert($0).inserted }
    }

    private static func findNode() async throws -> URL {
        let files = FileManager.default
        for directory in nodeDirectories() {
            try Task.checkCancellation()
            let executable = URL(fileURLWithPath: directory).appendingPathComponent("node")
            guard files.isExecutableFile(atPath: executable.path),
                  (try? executable.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) != true else { continue }
            let probe = Process()
            let output = Pipe()
            probe.executableURL = executable
            probe.arguments = ["--version"]
            var env = ProcessInfo.processInfo.environment
            env["PATH"] = nodeDirectories().joined(separator: ":")
            env.removeValue(forKey: "ELECTRON_RUN_AS_NODE")
            probe.environment = env
            probe.standardOutput = output
            probe.standardError = FileHandle.nullDevice
            guard (try? probe.run()) != nil else { continue }
            defer { if probe.isRunning { probe.terminate() } }
            let clock = ContinuousClock()
            let deadline = clock.now + .seconds(1)
            while probe.isRunning && clock.now < deadline {
                try await Task.sleep(for: .milliseconds(40))
            }
            guard !probe.isRunning, probe.terminationStatus == 0 else { continue }
            let version = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if version.first == "v", let major = Int(version.dropFirst().prefix { $0.isNumber }), major >= 24 {
                return executable
            }
        }
        throw LaunchError(message: "未找到 Node.js 24 或更新版本。请安装 Node.js 后重载插件。")
    }

    private static func loopbackOrigin(_ raw: String) -> URL? {
        guard let address = URLComponents(string: raw), address.scheme == "http", address.host == "127.0.0.1",
              let port = address.port, (1...65_535).contains(port),
              address.user == nil, address.password == nil, address.query == nil, address.fragment == nil,
              address.percentEncodedPath.isEmpty || address.percentEncodedPath == "/" else { return nil }
        return address.url
    }
}
