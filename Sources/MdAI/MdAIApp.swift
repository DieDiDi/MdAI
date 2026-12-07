import AppKit
import SwiftUI
import NotesContentFeature
import NotesManagerFeature

@main
struct MdAI: App {
    @NSApplicationDelegateAdaptor(MdAIDelegate.self) private var appDelegate

    var body: some Scene {
        Window("MdAI", id: "notes") {
            NotesWindow(appDelegate: appDelegate)
        }
        .defaultSize(width: 1240, height: 760)
        .windowStyle(.hiddenTitleBar)
        .commands { NotesPackageCommands() }
    }
}

private struct NotesWindow: View {
    @Environment(\.openWindow) private var openWindow
    @ObservedObject private var editor = NotesContentController.shared
    @State private var closeRequest = UUID()
    let appDelegate: MdAIDelegate

    var body: some View {
        NotesManagerView(closeRequest: closeRequest)
            .frame(minWidth: 900, minHeight: 560)
            .ignoresSafeArea(.container, edges: .top)
            .background(alignment: .topLeading) {
                WorkspaceCloseShortcut(canCloseTab: editor.document != nil) {
                    closeRequest = UUID()
                }
                .frame(width: 0, height: 0)
            }
            .onAppear { [openWindow] in
                appDelegate.openNotesWindow = { openWindow(id: "notes") }
            }
    }
}

private final class MdAIDelegate: NSObject, NSApplicationDelegate {
    var openNotesWindow: (() -> Void)?

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if let window = sender.windows.first(where: { $0.canBecomeMain && $0.isVisible }) {
            window.makeKeyAndOrderFront(nil)
        } else if let window = sender.windows.first(where: { $0.canBecomeMain && $0.isMiniaturized }) {
            window.deminiaturize(nil)
        } else {
            openNotesWindow?()
        }
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        Task { @MainActor in
            let allowed = await NotesContentController.shared.prepareToQuit {
                openNotesWindow?()
            }
            sender.reply(toApplicationShouldTerminate: allowed)
        }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        NotesContentController.shared.shutdown()
    }
}
