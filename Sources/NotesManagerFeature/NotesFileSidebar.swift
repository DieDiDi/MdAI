import AppKit
import CategoryUI
import MdAICore
import SwiftUI

struct NotesFileSidebar: View {
    @ObservedObject var library: NotesLibrary
    let isVisible: Bool
    @Binding var selectedCategory: UUID?
    let activeFile: URL?
    let importing: Bool
    let importFeedback: NotesImportFeedback?
    let onOpen: (URL) -> Void
    let onAdd: (UUID?, Bool) -> Void
    let onDrop: ([URL], UUID?) -> Bool
    @State private var editing: Edit?

    private struct Edit: Identifiable {
        let id = UUID()
        var category: NoteCategory?
        var parent: NoteCategory?
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("笔记分类").font(.system(size: 14, weight: .medium)).foregroundStyle(.secondary)
                Spacer()
                Menu {
                    Button("添加文件…") { onAdd(selectedCategory, false) }
                    Button("添加文件夹…") { onAdd(selectedCategory, true) }
                    Button("新建分类…") { editing = Edit() }
                } label: { Image(systemName: "plus").font(.system(size: 14, weight: .medium)) }
                .menuStyle(.borderlessButton).fixedSize()
                .controlSize(.regular)
                .disabled(importing || !library.isLoaded)
                .help("添加文件、文件夹或分类")
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            NotesOutline(sidebar: self)
            if importing || importFeedback != nil {
                Divider()
                HStack(spacing: 7) {
                    if importing { ProgressView().controlSize(.small) }
                    Text(importing ? "正在添加文件入口…" : (importFeedback?.message ?? ""))
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                .font(.caption).foregroundStyle(.secondary)
                .padding(.horizontal, 10).padding(.vertical, 7)
            }
        }
        .background(.background)
        .sheet(item: $editing) { edit in
            CategoryEditor(title: edit.category != nil ? "编辑分类" : "新建分类",
                subtitle: edit.parent.map { "在「\($0.name)」下新建子分类" }, context: .projects,
                name: edit.category?.name ?? "", icon: edit.category?.icon,
                colorHex: edit.category?.colorHex, confirmTitle: edit.category == nil ? "创建" : "保存") { name, artwork in
                guard let id = await library.saveCategory(id: edit.category?.id, parentID: edit.parent?.id,
                    name: name, icon: artwork.icon, colorHex: artwork.colorHex) else { return false }
                selectedCategory = id
                return true
            }
        }
    }

    func menu(file: NoteItem? = nil, category: NoteCategory? = nil, batch: Bool = false,
              onRemove: @escaping () -> Void = {}) -> NSMenu {
        let menu = NSMenu()
        func add(_ title: String, enabled: Bool = true, _ action: @escaping () -> Void) {
            let item = NotesMenuItem(title: title, action: #selector(NotesMenuItem.run), keyEquivalent: "")
            item.target = item
            item.handler = action
            item.isEnabled = enabled
            menu.addItem(item)
        }
        menu.autoenablesItems = false
        if batch {
            add("移除所选项目…", onRemove)
        } else if let file {
            add("在访达中显示") { NSWorkspace.shared.activateFileViewerSelecting([file.fileURL]) }
            add("重新定位文件…") {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = false
                panel.prompt = "重新定位"
                if panel.runModal() == .OK, let url = panel.url { Task { await library.relocate(file.id, to: url) } }
            }
            add("移除入口…", onRemove)
        } else {
            add("添加文件…", enabled: !importing) { onAdd(category?.id, false) }
            add("添加文件夹…", enabled: !importing) { onAdd(category?.id, true) }
            if let category {
                add("新建子分类…") { editing = Edit(parent: category) }
                add("编辑分类…") { editing = Edit(category: category) }
                menu.addItem(.separator())
                add("删除分类…", onRemove)
            } else {
                add("新建分类…") { editing = Edit() }
            }
        }
        return menu
    }

    func confirmRemoval(_ selection: NotesSelection, in window: NSWindow?) {
        guard let window else { return }
        let confirmed = library.removal(for: selection)
        guard !confirmed.isEmpty else { return }

        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "移除笔记入口或分类？"
        if let id = selection.categories.first, selection.categories.count == 1, selection.files.isEmpty,
           let category = library.categoriesByID[id] {
            alert.messageText = "删除分类「\(category.name)」？"
        } else if let id = selection.files.first, selection.files.count == 1, selection.categories.isEmpty,
                  let file = library.filesByID[id] {
            alert.messageText = "移除「\(file.name)」的入口？"
        }
        var summary: [String] = []
        if !confirmed.categories.isEmpty { summary.append("\(confirmed.categories.count) 个分类") }
        if !confirmed.files.isEmpty { summary.append("\(confirmed.files.count) 个笔记入口") }
        alert.informativeText = "将移除\(summary.joined(separator: "和"))。磁盘上的原文件会保留。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: confirmed.categories.isEmpty ? "移除" : "删除").keyEquivalent = ""
        alert.beginSheetModal(for: window) { response in
            guard response == .alertSecondButtonReturn else { return }
            Task { @MainActor in
                let categories = library.categoriesByID
                guard await library.remove(selection, confirmed: confirmed) else { return }
                var resolved = selectedCategory
                var visited = Set<UUID>()
                while let id = resolved, confirmed.categories.contains(id), visited.insert(id).inserted {
                    resolved = categories[id]?.parentID
                }
                if let id = resolved, library.categoriesByID[id] == nil { resolved = nil }
                if selectedCategory != resolved { selectedCategory = resolved }
            }
        }
    }
}

private final class NotesMenuItem: NSMenuItem {
    var handler: (() -> Void)?
    @objc func run() { handler?() }
}
