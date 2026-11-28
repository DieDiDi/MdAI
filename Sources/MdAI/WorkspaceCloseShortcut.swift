import AppKit
import SwiftUI

struct WorkspaceCloseShortcut: NSViewRepresentable {
    let canCloseTab: Bool
    let perform: () -> Void

    func makeNSView(context: Context) -> MonitorView {
        let view = MonitorView()
        view.canCloseTab = canCloseTab
        view.perform = perform
        return view
    }

    func updateNSView(_ view: MonitorView, context: Context) {
        view.canCloseTab = canCloseTab
        view.perform = perform
    }

    static func dismantleNSView(_ view: MonitorView, coordinator: Void) {
        view.stopMonitoring()
    }

    final class MonitorView: NSView {
        var canCloseTab = false
        var perform: (() -> Void)?
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stopMonitoring()
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self, self.canCloseTab, let window = self.window,
                      (event.window ?? NSApp.keyWindow) === window,
                      window.attachedSheet == nil,
                      event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command,
                      event.charactersIgnoringModifiers?.lowercased() == "w" else { return event }
                // Consume the shortcut before AppKit can dispatch the window's Close command.
                if !event.isARepeat { self.perform?() }
                return nil
            }
        }

        func stopMonitoring() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
    }
}
