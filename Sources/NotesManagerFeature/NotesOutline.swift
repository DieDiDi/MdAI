import AppKit
import SwiftUI
import CategoryUI
import MdAICore

private enum NoteRow: Hashable {
    case category(UUID), file(UUID)

    var categoryID: UUID? {
        if case let .category(id) = self { return id }
        return nil
    }
}
private final class NoteNode: NSObject {
    let key: NoteRow
    init(_ key: NoteRow) { self.key = key }
}

final class NoteTreeView: NSOutlineView {
    var rowMenu: ((Int) -> NSMenu?)?
    var activateRow: ((Int) -> Void)?
    var dragWriter: ((Int) -> NSPasteboardWriting?)?
    var removeSelection: (() -> Void)?
    private var press: (node: NoteNode, point: NSPoint)?
    private var trackingRow = false
    private var selectionAnchor: NoteNode?

    override func mouseDown(with event: NSEvent) {
        press = nil
        trackingRow = false
        let point = convert(event.locationInWindow, from: nil)
        let row = row(at: point)
        guard row >= 0 else {
            selectionAnchor = nil
            deselectAll(self)
            activateRow?(-1)
            return
        }
        guard let node = item(atRow: row) as? NoteNode, !frameOfOutlineCell(atRow: row).contains(point),
              event.modifierFlags.intersection([.control, .option]).isEmpty else {
            super.mouseDown(with: event)
            return
        }
        trackingRow = true
        window?.makeFirstResponder(self)
        let command = event.modifierFlags.contains(.command)
        if event.modifierFlags.contains(.shift) {
            let anchorRow = selectionAnchor.map { self.row(forItem: $0) } ?? -1
            let start = anchorRow >= 0 ? anchorRow : (selectedRow >= 0 ? selectedRow : row)
            selectionAnchor = item(atRow: start) as? NoteNode
            let range = min(start, row)..<(max(start, row) + 1)
            selectRowIndexes(IndexSet(integersIn: range), byExtendingSelection: command)
            return
        }
        selectionAnchor = node
        if command {
            var selection = selectedRowIndexes
            if selection.contains(row) { selection.remove(row) }
            else { selection.insert(row) }
            selectRowIndexes(selection, byExtendingSelection: false)
            return
        }
        press = (node, point)
        if !selectedRowIndexes.contains(row) {
            selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard trackingRow else { super.mouseDragged(with: event); return }
        guard let press else { return }
        let point = convert(event.locationInWindow, from: nil)
        guard hypot(point.x - press.point.x, point.y - press.point.y) >= 4 else { return }
        self.press = nil
        let row = row(forItem: press.node)
        guard row >= 0, selectedRowIndexes.contains(row), let writer = dragWriter?(row) else { return }
        let item = NSDraggingItem(pasteboardWriter: writer)
        let frame = rect(ofRow: row).intersection(visibleRect)
        guard !frame.isEmpty, let snapshot = bitmapImageRepForCachingDisplay(in: frame) else { return }
        cacheDisplay(in: frame, to: snapshot)
        let image = NSImage(size: frame.size)
        image.addRepresentation(snapshot)
        item.setDraggingFrame(frame, contents: image)
        beginDraggingSession(with: [item], event: event, source: self)
    }

    override func mouseUp(with event: NSEvent) {
        guard trackingRow else { super.mouseUp(with: event); return }
        let click = press
        press = nil
        trackingRow = false
        let point = convert(event.locationInWindow, from: nil)
        let row = row(at: point)
        if let click, row >= 0, (item(atRow: row) as? NoteNode) === click.node,
           hypot(point.x - click.point.x, point.y - click.point.y) < 4 {
            selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
            activateRow?(row)
        }
    }

    override func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        context == .withinApplication ? .move : []
    }

    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 36, 76:
            if numberOfSelectedRows == 1 { activateRow?(selectedRow) }
        case 51, 117:
            if numberOfSelectedRows > 0 { removeSelection?() }
        default:
            super.keyDown(with: event)
        }
    }
    override func menu(for event: NSEvent) -> NSMenu? {
        let row = row(at: convert(event.locationInWindow, from: nil))
        if row >= 0, !selectedRowIndexes.contains(row) {
            selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
            selectionAnchor = item(atRow: row) as? NoteNode
        }
        return rowMenu?(row)
    }
}

struct NotesOutline: NSViewRepresentable {
    var sidebar: NotesFileSidebar
    let categorySameLevelOnly: Bool
    let revision: Int
    @Environment(\.colorScheme) var scheme
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let outline = NoteTreeView()
        let column = NSTableColumn(identifier: .init("notes"))
        outline.addTableColumn(column)
        outline.outlineTableColumn = column
        outline.headerView = nil
        outline.verticalMotionCanBeginDrag = true
        outline.style = .sourceList
        outline.rowSizeStyle = .custom
        outline.rowHeight = 30
        outline.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        outline.allowsEmptySelection = true
        outline.allowsMultipleSelection = true
        outline.indentationPerLevel = 15
        outline.setAccessibilityLabel("笔记分类")
        let c = context.coordinator
        outline.delegate = c
        outline.dataSource = c
        outline.activateRow = { [weak c, weak outline] row in
            guard let outline else { return }
            c?.activate(row, in: outline)
        }
        outline.dragWriter = { [weak c, weak outline] row in
            guard let outline else { return nil }
            return c?.dragWriter(row, in: outline)
        }
        outline.rowMenu = { [weak c, weak outline] row in
            guard let outline else { return nil }
            return c?.menu(row, in: outline)
        }
        outline.removeSelection = { [weak c, weak outline] in
            guard let outline else { return }
            c?.removeSelection(in: outline)
        }
        outline.registerForDraggedTypes([Coordinator.noteType, Coordinator.categoryType, .fileURL])
        outline.setDraggingSourceOperationMask(.move, forLocal: true)
        outline.setDraggingSourceOperationMask([], forLocal: false)
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = outline
        outline.autoresizingMask = [.width]
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let tree = scroll.documentView as? NoteTreeView else { return }
        context.coordinator.update(self, tree)
    }

    @MainActor final class Coordinator: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate {
        static let noteType = NSPasteboard.PasteboardType("com.vibecoding.projectmanage.MdAI.note-entry")
        static let categoryType = NSPasteboard.PasteboardType("com.vibecoding.projectmanage.MdAI.note-category")
        private var host: NotesOutline
        private var sidebar: NotesFileSidebar { host.sidebar }
        private var lib: NotesLibrary { sidebar.library }
        private var nodes: [NoteRow: NoteNode] = [:]
        private var categories: [UUID?: [UUID]] = [:]
        private var files: [UUID?: [UUID]] = [:]
        private var revision = -1
        private var workspace: URL?
        private var activeFile: URL?
        private var lastFeedback: UUID?
        private var selectedCategory: UUID?
        private var expandedCategories: Set<UUID>
        private var restoringExpansion = false

        init(_ host: NotesOutline) {
            self.host = host
            expandedCategories = host.sidebar.library.loadExpandedCategories()
        }

        private func node(_ key: NoteRow) -> NoteNode {
            if let n = nodes[key] { return n }
            let n = NoteNode(key)
            nodes[key] = n
            return n
        }

        func update(_ new: NotesOutline, _ tree: NSOutlineView) {
            let changedAppearance = new.scheme != host.scheme
            host = new
            let changed = revision != new.revision
            let workspaceChanged = workspace != lib.workspace
            if changed || changedAppearance {
                let selection = workspaceChanged ? [] : selectedNodes(in: tree)
                let previousCategories = categories
                workspace = lib.workspace
                categories = lib.categoryChildren
                files = lib.fileChildren
                restoringExpansion = true
                if !changedAppearance, !workspaceChanged, revision + 1 == new.revision, revision >= 0,
                   let affected = lib.affectedFolders,
                   !affected.contains(nil) {
                    for id in affected.compactMap({ $0 }) {
                        tree.reloadItem(node(.category(id)), reloadChildren: true)
                    }
                } else {
                    tree.reloadData()
                    restoreExpandedChildren(of: nil, in: tree)
                    if !workspaceChanged {
                        let removed = previousCategories.values.joined().filter { lib.categoriesByID[$0] == nil }
                        let retained = expandedCategories.subtracting(removed)
                        if retained != expandedCategories {
                            expandedCategories = retained
                            lib.saveExpandedCategories(retained)
                        }
                    }
                    nodes = nodes.filter { key, _ in
                        switch key {
                        case .file(let id): return lib.filesByID[id] != nil
                        case .category(let id): return lib.categoriesByID[id] != nil
                        }
                    }
                }
                restoringExpansion = false
                let visibleSelection = selection.compactMap { entry -> Int? in
                    let row = tree.row(forItem: entry)
                    return row >= 0 ? row : nil
                }
                tree.selectRowIndexes(IndexSet(visibleSelection), byExtendingSelection: false)
                revision = new.revision
            }
            if let feedback = sidebar.importFeedback, feedback.id != lastFeedback {
                lastFeedback = feedback.id
                let keepOpen = Set(feedback.result.rootCategoryIDs)
                for id in feedback.result.createdCategoryIDs.subtracting(keepOpen) {
                    tree.collapseItem(node(.category(id)))
                }
                if let target = feedback.target { reveal(target, in: tree) }
                for id in keepOpen { reveal(id, in: tree) }
            }
            if sidebar.selectedCategory != selectedCategory {
                selectedCategory = sidebar.selectedCategory
                if let id = selectedCategory, let parent = lib.categoriesByID[id]?.parentID { reveal(parent, in: tree) }
            }
            if let url = sidebar.activeFile, activeFile != url, tree.numberOfSelectedRows <= 1,
               let f = lib.filesByID.values.first(where: { $0.fileURL == url }) {
                if let id = f.categoryID { reveal(id, in: tree) }
                let row = tree.row(forItem: node(.file(f.id)))
                if row >= 0 {
                    tree.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
                    tree.scrollRowToVisible(row)
                }
            }
            activeFile = sidebar.activeFile
        }

        private func restoreExpandedChildren(of parent: UUID?, in tree: NSOutlineView) {
            var pending = categories[parent] ?? []
            while let id = pending.popLast() {
                guard expandedCategories.contains(id) else { continue }
                tree.expandItem(node(.category(id)))
                pending.append(contentsOf: categories[id] ?? [])
            }
        }

        func outlineViewItemDidExpand(_ notification: Notification) {
            guard !restoringExpansion, let tree = notification.object as? NSOutlineView,
                  let id = (notification.userInfo?["NSObject"] as? NoteNode)?.key.categoryID else { return }
            if expandedCategories.insert(id).inserted { lib.saveExpandedCategories(expandedCategories) }
            restoringExpansion = true
            restoreExpandedChildren(of: id, in: tree)
            restoringExpansion = false
        }

        func outlineViewItemDidCollapse(_ notification: Notification) {
            guard !restoringExpansion, let tree = notification.object as? NSOutlineView,
                  let entry = notification.userInfo?["NSObject"] as? NoteNode,
                  let id = entry.key.categoryID else { return }
            // AppKit also collapses descendants. Retain their preferences while they are hidden.
            Task { [weak self, weak tree] in
                guard let self, let tree, tree.row(forItem: entry) >= 0, !tree.isItemExpanded(entry),
                      expandedCategories.remove(id) != nil else { return }
                lib.saveExpandedCategories(expandedCategories)
            }
        }

        private func reveal(_ id: UUID, in tree: NSOutlineView) {
            var path: [UUID] = []
            var seen = Set<UUID>()
            var current: UUID? = id
            while let id = current, let c = lib.categoriesByID[id], seen.insert(id).inserted {
                path.append(id)
                current = c.parentID
            }
            for id in path.reversed() { tree.expandItem(node(.category(id))) }
        }

        func outlineView(_ outlineView: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
            let key = (item as? NoteNode)?.key
            if case .file = key { return 0 }
            let parent = key?.categoryID
            return (categories[parent]?.count ?? 0) + (files[parent]?.count ?? 0)
        }

        func outlineView(_ outlineView: NSOutlineView, child index: Int, ofItem item: Any?) -> Any {
            let parent = (item as? NoteNode)?.key.categoryID
            let children = categories[parent, default: []]
            if index < children.count { return node(.category(children[index])) }
            return node(.file(files[parent, default: []][index - children.count]))
        }
        func outlineView(_ outlineView: NSOutlineView, isItemExpandable item: Any) -> Bool {
            switch (item as? NoteNode)?.key {
            case .category: return true
            default: return false
            }
        }

        func outlineView(_ tree: NSOutlineView, viewFor tableColumn: NSTableColumn?, item: Any) -> NSView? {
            guard let n = item as? NoteNode else { return nil }
            let cell = (tree.makeView(withIdentifier: .init("entry"), owner: self) as? NoteCell) ?? NoteCell()
            var name: String, icon: String, count: Int?
            var tint = NSColor.secondaryLabelColor
            cell.toolTip = nil
            switch n.key {
            case .category(let id):
                guard let c = lib.categoriesByID[id] else { return nil }
                name = c.name; icon = c.icon; count = files[id]?.count ?? 0
                tint = NSColor(CategoryArtwork.tint(hex: c.colorHex, colorScheme: host.scheme))
            case .file(let id):
                guard let f = lib.filesByID[id] else { return nil }
                name = f.name; icon = "doc.text"; cell.toolTip = f.fileURL.path
            }
            cell.textField?.stringValue = name
            cell.imageView?.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
            cell.imageView?.contentTintColor = tint
            cell.count.stringValue = count.map(String.init) ?? ""
            return cell
        }

        func activate(_ row: Int, in tree: NoteTreeView) {
            guard row >= 0 else { sidebar.selectedCategory = nil; return }
            guard let n = tree.item(atRow: row) as? NoteNode else { return }
            switch n.key {
            case .file(let id):
                if let f = lib.filesByID[id] { sidebar.selectedCategory = f.categoryID; sidebar.onOpen(f.fileURL) }
            case .category(let id):
                sidebar.selectedCategory = id
                if tree.isItemExpanded(n) { tree.collapseItem(n) } else { tree.expandItem(n) }
            }
        }
        private func selectedNodes(in tree: NSOutlineView) -> [NoteNode] {
            tree.selectedRowIndexes.compactMap { tree.item(atRow: $0) as? NoteNode }
        }

        private func selection(in tree: NoteTreeView) -> NotesSelection {
            var selection = NotesSelection()
            for entry in selectedNodes(in: tree) {
                switch entry.key {
                case .file(let id): selection.files.insert(id)
                case .category(let id): selection.categories.insert(id)
                }
            }
            return selection
        }

        func removeSelection(in tree: NoteTreeView) {
            sidebar.confirmRemoval(selection(in: tree), in: tree.window)
        }

        func menu(_ row: Int, in tree: NoteTreeView) -> NSMenu? {
            if row < 0 { return sidebar.menu() }
            guard let entry = tree.item(atRow: row) as? NoteNode else { return nil }
            let selection = selection(in: tree)
            let remove = { [weak tree] in
                self.sidebar.confirmRemoval(selection, in: tree?.window)
            }
            if selection.files.count + selection.categories.count > 1 {
                return sidebar.menu(batch: true, onRemove: remove)
            }
            switch entry.key {
            case .file(let id): return lib.filesByID[id].map { sidebar.menu(file: $0, onRemove: remove) }
            case .category(let id): return lib.categoriesByID[id].map { sidebar.menu(category: $0, onRemove: remove) }
            }
        }

        func dragWriter(_ row: Int, in tree: NoteTreeView) -> NSPasteboardWriting? {
            guard let key = (tree.item(atRow: row) as? NoteNode)?.key else { return nil }
            let writer = NSPasteboardItem()
            switch key {
            case .category(let id):
                guard tree.numberOfSelectedRows == 1 else { return nil }
                writer.setString(id.uuidString, forType: Self.categoryType)
            case .file:
                let ids = selection(in: tree).files
                guard !ids.isEmpty, ids.count == tree.numberOfSelectedRows else { return nil }
                writer.setString(ids.map(\.uuidString).joined(separator: ","), forType: Self.noteType)
            }
            return writer
        }

        private func draggedFiles(_ board: NSPasteboard) -> Set<UUID>? {
            guard let content = board.string(forType: Self.noteType) else { return nil }
            let identifiers = content.split(separator: ",")
            let ids = Set(identifiers.compactMap { UUID(uuidString: String($0)) })
            guard !ids.isEmpty, ids.count == identifiers.count, ids.allSatisfy({ lib.filesByID[$0] != nil }) else {
                return nil
            }
            return ids
        }
        private func dropCategory(_ tree: NSOutlineView, _ info: NSDraggingInfo) -> UUID? {
            let row = tree.row(at: tree.convert(info.draggingLocation, from: nil))
            guard row >= 0, let n = tree.item(atRow: row) as? NoteNode else { return nil }
            switch n.key {
            case .file(let id): return lib.filesByID[id]?.categoryID
            case .category(let id): return id
            }
        }

        private struct CategoryDrop {
            let source: UUID
            let parent: UUID?
            var insertion: (index: Int, before: UUID?)? = nil
        }

        private func categoryDrop(_ tree: NSOutlineView, _ info: NSDraggingInfo, item: Any?, index: Int) -> CategoryDrop? {
            guard let value = info.draggingPasteboard.string(forType: Self.categoryType),
                  let source = UUID(uuidString: value), let moving = lib.categoriesByID[source] else { return nil }
            let point = tree.convert(info.draggingLocation, from: nil)
            let row = tree.row(at: point)
            if row >= 0 {
                if let hoveredID = (tree.item(atRow: row) as? NoteNode)?.key.categoryID,
                   let hovered = lib.categoriesByID[hoveredID] {
                    let frame = tree.rect(ofRow: row)
                    let edgeHeight = frame.height / 4
                    let before = point.y < frame.minY + edgeHeight
                    let after = point.y >= frame.maxY - edgeHeight
                    if !before, !after {
                        return categoryMove(source, to: hoveredID)
                    }
                    if hovered.parentID == moving.parentID,
                       let hoveredIndex = categories[moving.parentID]?.firstIndex(of: hoveredID) {
                        // The lower edge of an expanded sibling inserts after its whole branch.
                        return categoryReorder(moving, at: hoveredIndex + (after ? 1 : 0))
                    }
                }
                let proposedParent = (item as? NoteNode)?.key.categoryID
                if index >= 0, item == nil || proposedParent != nil, proposedParent == moving.parentID {
                    return categoryReorder(moving, at: index)
                }
                guard item == nil, index >= 0 else { return nil }
            }
            return categoryMove(source, to: nil)
        }

        private func categoryMove(_ source: UUID, to parent: UUID?) -> CategoryDrop? {
            guard !host.categorySameLevelOnly, lib.canMoveCategory(source, to: parent) else { return nil }
            return CategoryDrop(source: source, parent: parent)
        }

        private func categoryReorder(_ moving: NoteCategory, at index: Int) -> CategoryDrop? {
            let siblings = categories[moving.parentID, default: []]
            guard let from = siblings.firstIndex(of: moving.id), index <= siblings.count,
                  index != from, index != from + 1 else { return nil }
            let before = index < siblings.count ? siblings[index] : nil
            return CategoryDrop(source: moving.id, parent: moving.parentID, insertion: (index, before))
        }

        private func showDropTarget(_ category: UUID?, in tree: NSOutlineView) {
            if let category {
                tree.setDropItem(node(.category(category)), dropChildIndex: NSOutlineViewDropOnItemIndex)
            } else {
                tree.setDropItem(nil, dropChildIndex: outlineView(tree, numberOfChildrenOfItem: nil))
            }
        }

        func outlineView(_ tree: NSOutlineView, validateDrop info: NSDraggingInfo, proposedItem item: Any?, proposedChildIndex index: Int) -> NSDragOperation {
            guard sidebar.isVisible, lib.isLoaded else { return [] }
            let board = info.draggingPasteboard
            let operation: NSDragOperation
            if info.draggingSource as? NSOutlineView === tree {
                if board.availableType(from: [Self.categoryType]) != nil {
                    guard let drop = categoryDrop(tree, info, item: item, index: index) else { return [] }
                    if let insertion = drop.insertion {
                        tree.setDropItem(drop.parent.map { node(.category($0)) }, dropChildIndex: insertion.index)
                    } else {
                        showDropTarget(drop.parent, in: tree)
                    }
                    return .move
                }
                guard board.availableType(from: [Self.noteType]) != nil else { return [] }
                operation = .move
            } else {
                guard !sidebar.importing, board.availableType(from: [.fileURL]) != nil else { return [] }
                operation = .copy
            }
            showDropTarget(dropCategory(tree, info), in: tree)
            return operation
        }

        func outlineView(_ tree: NSOutlineView, acceptDrop info: NSDraggingInfo, item: Any?, childIndex index: Int) -> Bool {
            let category = (item as? NoteNode)?.key.categoryID
            guard sidebar.isVisible, lib.isLoaded, item == nil || category != nil else { return false }
            if let category, lib.categoriesByID[category] == nil { return false }
            let board = info.draggingPasteboard
            let isLocal = info.draggingSource as? NSOutlineView === tree
            if isLocal, board.availableType(from: [Self.categoryType]) != nil {
                guard let drop = categoryDrop(tree, info, item: item, index: index), drop.parent == category else { return false }
                Task { [weak tree] in
                    if let insertion = drop.insertion {
                        guard await lib.reorderCategory(drop.source, before: insertion.before, in: drop.parent) else { return }
                    } else {
                        guard await lib.moveCategory(drop.source, to: drop.parent) else { return }
                    }
                    sidebar.selectedCategory = drop.source
                    guard let tree else { return }
                    update(host, tree)
                    if let parent = drop.parent { reveal(parent, in: tree) }
                    let row = tree.row(forItem: node(.category(drop.source)))
                    if row >= 0 {
                        tree.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
                        tree.scrollRowToVisible(row)
                    }
                }
                return true
            }
            guard dropCategory(tree, info) == category else { return false }
            if isLocal {
                guard let ids = draggedFiles(board) else { return false }
                if let category { tree.expandItem(node(.category(category))) }
                Task { if await lib.move(ids, to: category) { sidebar.selectedCategory = category } }
                return true
            }
            let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
            return sidebar.onDrop(urls, category)
        }
    }
}

private final class NoteCell: NSTableCellView {
    let count = NSTextField(labelWithString: "")
    init() {
        super.init(frame: .zero)
        identifier = .init("entry")
        let icon = NSImageView()
        icon.symbolConfiguration = .init(pointSize: 15, weight: .regular)
        let name = NSTextField(labelWithString: "")
        name.font = .systemFont(ofSize: 14)
        name.lineBreakMode = .byTruncatingMiddle
        name.setContentHuggingPriority(.defaultLow, for: .horizontal)
        name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        count.font = .systemFont(ofSize: 12)
        count.textColor = .secondaryLabelColor
        let stack = NSStackView(views: [icon, name, count])
        stack.spacing = 6
        addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 18),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -5),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor)
        ])
        imageView = icon
        textField = name
    }
    required init?(coder: NSCoder) { nil }
}
