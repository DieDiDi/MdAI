import AppKit
import NotesContentFeature

@MainActor
final class NotesWindowLauncher {

    func open(_ file: URL) async throws {
        guard FileManager.default.fileExists(atPath: file.path),
              FileManager.default.isReadableFile(atPath: file.path) else {
            throw CocoaError(.fileReadNoSuchFile, userInfo: [NSLocalizedDescriptionKey: "文件不存在或无法读取，请重新定位原文件。"])
        }
        guard let helper = NotesContentController.shared.runtimeURL else {
            throw CocoaError(.fileNoSuchFile, userInfo: [NSLocalizedDescriptionKey: "笔记组件尚未构建，请运行 make package。"])
        }
        let manifest = helper.appendingPathComponent("Contents/Resources/SupportedExtensions.json")
        let extensions = try JSONDecoder().decode([String].self, from: Data(contentsOf: manifest))
        if !Self.supports(file, extensions: extensions) {
            let alert = NSAlert()
            alert.messageText = "Yank Note 暂不支持这个文件格式"
            alert.informativeText = file.lastPathComponent
            alert.addButton(withTitle: "用系统应用打开")
            alert.addButton(withTitle: "取消")
            if alert.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(file) }
            return
        }
        try await NotesContentController.shared.open(file)
    }

    static func supports(_ file: URL, extensions: [String]) -> Bool {
        let name = file.lastPathComponent.lowercased()
        return extensions.contains { name.hasSuffix($0.lowercased()) }
    }
}
