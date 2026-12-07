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
    let onWorkspace: (WorkspaceAction) -> Void
    let onFileAction: (WorkspaceFileAction) -> Void
    @AppStorage("notes.categorySameLevelOnly") private var categorySameLevelOnly = false
    @State private var editing: Edit?

    private struct Edit: Identifiable {
        let id = UUID()
        var category: NoteCategory?
        var parent: NoteCategory?
    }

    private var canEditLibrary: Bool { library.isLoaded && !importing }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer(minLength: 64)
                workspaceMenu
            }
            .padding(.horizontal, 12)
            .frame(height: 34)

            Divider().padding(.horizontal, 12)

            HStack(spacing: 4) {
                Toggle("仅同级排序", isOn: $categorySameLevelOnly)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .help("打开后，拖动分类只能调整同级顺序")
                Spacer()
                Button { onFileAction(.create) } label: {
                    Image(systemName: "doc.badge.plus")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canEditLibrary || library.workspace == nil)
                .accessibilityLabel("新建 Markdown")
                .help("新建 Markdown")
                Menu {
                    if library.workspace != nil { Button("新建笔记…") { onFileAction(.create) } }
                    Button("添加文件…") { onAdd(selectedCategory, false) }
                    Button("添加文件夹…") { onAdd(selectedCategory, true) }
                    Button("新建分类…") { editing = Edit() }
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 13, weight: .medium))
                        .frame(width: 22, height: 24)
                        .contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .disabled(!canEditLibrary)
                .accessibilityLabel("添加")
                .help("添加文件、文件夹或分类")
            }
            .padding(.horizontal, 12)
            .frame(height: 33)

            NotesOutline(sidebar: self, categorySameLevelOnly: categorySameLevelOnly, revision: library.revision)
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

    private var workspaceMenu: some View {
        let name = library.workspace?.lastPathComponent ?? "旧笔记库"
        return Menu {
            Button("创建或打开工作目录…") { onWorkspace(.open) }
            Button("复制旧库到工作目录…") { onWorkspace(.migrate) }
            if library.workspace != nil {
                Button("刷新工作目录") { onWorkspace(.refresh) }
                Button("返回旧笔记库") { onWorkspace(.legacy) }
            }
        } label: {
            Label {
                Text(name)
                    .lineLimit(1)
                    .truncationMode(.tail)
            } icon: {
                Image(systemName: "folder")
            }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.visible)
        .controlSize(.small)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 4)
        .frame(height: 24)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: 6))
        .disabled(!canEditLibrary)
        .accessibilityLabel("工作目录，\(name)")
        .help(library.workspace?.path ?? "打开工作目录或切换旧笔记库")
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
            add(library.workspace == nil ? "移除所选项目…" : "移除分类或分类入口…", onRemove)
        } else if let file {
            add("在访达中显示") { NSWorkspace.shared.activateFileViewerSelecting([file.fileURL]) }
            if library.workspace != nil {
                add("改名…") { onFileAction(.rename(file)) }
                add("删除库内文件…") { onFileAction(.trash(file)) }
                if file.categoryID != nil { add("从分类移除…", onRemove) }
                return menu
            }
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
        if library.workspace != nil { alert.messageText = "移除分类或分类入口？" }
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

enum WorkspaceAction {
    case open, migrate, refresh, legacy
}

enum WorkspaceFileAction {
    case create
    case rename(NoteItem)
    case trash(NoteItem)
}
