import AppKit
import SwiftUI

@MainActor
public struct NotesPackageCommands: Commands {
    @ObservedObject private var library = NotesLibrary.shared
    @State private var packaging = false

    public init() {}

    public var body: some Commands {
        CommandGroup(after: .pasteboard) {
            Button(packaging ? "正在打包笔记…" : "打包笔记…") {
                guard !packaging else { return }
                packaging = true
                Task {
                    defer { packaging = false }
                    await packageNotes()
                }
            }
            .disabled(packaging || !library.isLoaded || (library.files.isEmpty && library.categories.isEmpty))
        }
    }

    private func packageNotes() async {
        guard let destination = await chooseDestination() else { return }
        guard let data = await library.dataForPackaging() else { return }
        do {
            let result = try await Task.detached(priority: .userInitiated) {
                try NotesPackager.write(data, to: destination)
            }.value
            let alert = NSAlert()
            alert.messageText = "笔记打包完成"
            let renamed = result.renamed == 0 ? "" : "\n已调整 \(result.renamed) 个名称以避免冲突或适配文件名。"
            alert.informativeText = "已复制 \(result.files) 个文件，创建 \(result.categories) 个分类文件夹。\(renamed)\n\(destination.path)"
            alert.addButton(withTitle: "在访达中显示")
            alert.addButton(withTitle: "好")
            if await show(alert) == .alertFirstButtonReturn {
                NSWorkspace.shared.activateFileViewerSelecting([destination])
            }
        } catch {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "笔记打包失败"
            alert.informativeText = error.localizedDescription
            alert.addButton(withTitle: "好")
            _ = await show(alert)
        }
    }

    private func chooseDestination() async -> URL? {
        let panel = NSSavePanel()
        panel.title = "打包笔记"
        panel.message = "选择打包位置和新文件夹名称。"
        panel.nameFieldLabel = "文件夹名称"
        panel.nameFieldStringValue = "MdAI 笔记"
        panel.prompt = "打包"
        panel.canCreateDirectories = true
        let delegate = PackageDestinationValidator()
        panel.delegate = delegate
        let response: NSApplication.ModalResponse
        if let window = NSApp.keyWindow ?? NSApp.mainWindow, window.attachedSheet == nil {
            response = await panel.beginSheetModal(for: window)
        } else {
            response = await panel.begin()
        }
        return withExtendedLifetime(delegate) { response == .OK ? panel.url : nil }
    }

    private func show(_ alert: NSAlert) async -> NSApplication.ModalResponse {
        if let window = NSApp.keyWindow ?? NSApp.mainWindow, window.attachedSheet == nil {
            return await alert.beginSheetModal(for: window)
        }
        return alert.runModal()
    }
}

@MainActor
private final class PackageDestinationValidator: NSObject, NSOpenSavePanelDelegate {
    func panel(_ sender: Any, validate url: URL) throws {
        try NotesPackager.checkDestination(url)
    }
}
