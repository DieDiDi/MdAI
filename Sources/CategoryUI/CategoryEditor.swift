import SwiftUI

public struct CategoryEditor: View {
    let title: String
    let subtitle: String?
    let context: CategoryIconContext
    let confirmTitle: String
    let onSave: (String, CategoryArtwork) async -> Bool

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @State private var name: String
    @State private var icon: String
    @State private var colorHex: String?
    @State private var showAll = false
    @State private var search = ""
    @State private var saving = false
    @State private var saveFailed = false
    @FocusState private var isFieldFocused: Bool

    public init(
        title: String,
        subtitle: String? = nil,
        context: CategoryIconContext,
        name: String = "",
        icon: String? = nil,
        colorHex: String? = nil,
        confirmTitle: String = "保存",
        onSave: @escaping (String, CategoryArtwork) async -> Bool
    ) {
        self.title = title
        self.subtitle = subtitle
        self.context = context
        self.confirmTitle = confirmTitle
        self.onSave = onSave
        _name = State(initialValue: name)
        _icon = State(initialValue: icon ?? context.defaultIcon)
        _colorHex = State(initialValue: colorHex)
    }

    public var body: some View {
        let tint = CategoryColor.tint(hex: colorHex, colorScheme: colorScheme)

        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                CategoryIconBadge(icon: icon, tint: tint, size: 46)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    if let subtitle {
                        Text(subtitle).font(.caption).foregroundStyle(.secondary)
                    }
                    TextField("分类名称", text: $name)
                        .textFieldStyle(.roundedBorder)
                        .focused($isFieldFocused)
                        .onSubmit(save)
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("颜色").font(.subheadline)
                HStack(spacing: 7) {
                    ForEach(CategoryColor.palette) { color in
                        swatch(color)
                    }
                }
            }

            HStack(spacing: 10) {
                Picker("图标范围", selection: $showAll) {
                    Text("推荐").tag(false)
                    Text("全部图标").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .onChange(of: showAll) { _, all in
                    if !all { search = "" }
                }
                Spacer()
                TextField("搜索图标", text: $search)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 160)
                    .onChange(of: search) { _, query in
                        if !query.isEmpty { showAll = true }
                    }
            }

            CategoryIconGrid(options: visibleIcons, selection: $icon, tint: tint)

            if saveFailed {
                Text("无法保存分类，请检查名称或重试。").font(.caption).foregroundStyle(.red)
            }

            HStack(spacing: 12) {
                Spacer()
                Button("取消") { dismiss() }.disabled(saving)
                    .keyboardShortcut(.cancelAction)
                Button(confirmTitle, action: save)
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(24)
        .frame(width: 490)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                isFieldFocused = true
            }
        }
    }

    private var visibleIcons: [CategoryIconOption] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        if !query.isEmpty { return CategoryIconOption.all.filter { $0.matches(query) } }
        return showAll ? CategoryIconOption.all : Array(context.recommendedIcons.prefix(18))
    }

    private func swatch(_ color: CategoryColor) -> some View {
        let selected = colorHex?.uppercased() == color.hex
        let tint = CategoryColor.tint(hex: color.hex, colorScheme: colorScheme)
        return Button {
            colorHex = color.hex
        } label: {
            Circle()
                .fill(color.hex == nil ? Color.secondary.opacity(0.18) : tint)
                .frame(width: 23, height: 23)
                .overlay {
                    if selected {
                        Image(systemName: "checkmark")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(color.hex == nil ? Color.primary : (colorScheme == .dark ? Color.black : Color.white))
                    } else if color.hex == nil {
                        Image(systemName: "circle.lefthalf.filled")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(2)
                .overlay { Circle().strokeBorder(selected ? tint : .clear, lineWidth: 1.5) }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(color.name)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .help(color.name)
    }

    private func save() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !saving, !trimmed.isEmpty else { return }
        saving = true
        Task { @MainActor in
            if await onSave(trimmed, CategoryArtwork(icon: icon, colorHex: colorHex)) { dismiss() }
            else { saveFailed = true }
            saving = false
        }
    }
}

// 自适应图标网格与选中样式改编自 jaywcjlove/SFSymbolsPicker（MIT）。
private struct CategoryIconGrid: View {
    let options: [CategoryIconOption]
    @Binding var selection: String
    let tint: Color

    var body: some View {
        ScrollView {
            if options.isEmpty {
                Text("未找到匹配图标")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 100)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 40, maximum: 52), spacing: 7)], spacing: 7) {
                    ForEach(options) { option in
                        let selected = selection == option.id
                        Button {
                            selection = option.id
                        } label: {
                            Image(systemName: option.id)
                                .font(.system(size: 20))
                                .foregroundStyle(selected ? tint : Color.primary)
                                .frame(maxWidth: .infinity, minHeight: 38)
                                .background(selected ? tint.opacity(0.15) : Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8))
                                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? tint : .clear) }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(option.name)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .help(option.name)
                    }
                }
                .padding(.trailing, 4)
            }
        }
        .frame(height: 131)
    }
}
