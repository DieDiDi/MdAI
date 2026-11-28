import SwiftUI

public enum CategoryIconContext {
    case projects
    case scripts
    case applications

    var defaultIcon: String {
        switch self {
        case .projects: "folder"
        case .scripts: "terminal"
        case .applications: "square.grid.2x2"
        }
    }

    var recommendedIcons: [CategoryIconOption] {
        switch self {
        case .projects: CategoryIconOption.projects + CategoryIconOption.common
        case .scripts: CategoryIconOption.scripts + CategoryIconOption.common
        case .applications: CategoryIconOption.applications + CategoryIconOption.common
        }
    }
}

public struct CategoryArtwork {
    public static func tint(hex: String?, colorScheme: ColorScheme) -> Color {
        CategoryColor.tint(hex: hex, colorScheme: colorScheme)
    }

    public let icon: String
    public let colorHex: String?
}

struct CategoryIconOption: Identifiable {
    let id: String
    let name: String

    private init(_ id: String, _ name: String) {
        self.id = id
        self.name = name
    }

    static let common: [Self] = [
        .init("folder", "文件夹"), .init("star", "星标 收藏"), .init("tag", "标签"),
        .init("tray", "收件箱"), .init("archivebox", "归档"), .init("bookmark", "书签"),
        .init("heart", "喜欢"), .init("bolt", "闪电 快速"), .init("flag", "旗标"),
        .init("lightbulb", "灵感"), .init("sparkles", "灵感 AI"), .init("lock.shield", "安全")
    ]

    static let projects: [Self] = [
        .init("briefcase.fill", "工作 项目"), .init("chevron.left.forwardslash.chevron.right", "代码 开发"),
        .init("globe", "网页 前端"), .init("iphone", "手机 移动端"), .init("macwindow", "桌面客户端"),
        .init("cylinder", "数据库"), .init("server.rack", "服务器 后端"), .init("network", "网络 基础设施"),
        .init("cube", "组件 模块"), .init("testtube.2", "实验 测试"), .init("doc.text", "文档"),
        .init("arrow.triangle.branch", "分支 Git"), .init("shippingbox", "发布 软件包"),
        .init("person.2", "团队"), .init("folder.badge.gearshape", "工程目录"), .init("checklist", "任务 清单")
    ]

    static let scripts: [Self] = [
        .init("terminal", "终端 命令"), .init("hammer.fill", "构建 编译"), .init("paperplane", "部署 发布"),
        .init("arrow.triangle.2.circlepath", "同步"), .init("externaldrive", "备份 存储"),
        .init("clock", "定时 计划"), .init("trash", "清理"), .init("gearshape.2", "配置 设置"),
        .init("arrow.down.circle", "下载 导入"), .init("arrow.up.circle", "上传 导出"),
        .init("arrow.left.arrow.right", "转换"), .init("play.circle", "执行"),
        .init("stethoscope", "诊断"), .init("doc.plaintext", "日志"), .init("point.3.connected.trianglepath.dotted", "工作流 自动化")
    ]

    static let applications: [Self] = [
        .init("square.grid.2x2", "应用"), .init("safari", "浏览器"), .init("wrench.and.screwdriver", "开发工具"),
        .init("paintbrush", "设计"), .init("doc.on.doc", "办公"), .init("bubble.left.and.bubble.right", "沟通 聊天"),
        .init("photo", "图片"), .init("music.note", "音乐"), .init("video", "视频"),
        .init("gearshape", "系统工具 设置"), .init("book", "阅读"), .init("gamecontroller", "游戏"),
        .init("chart.bar", "数据分析"), .init("cloud", "云盘"), .init("envelope", "邮件"),
        .init("calendar", "日历"), .init("headphones", "音频"), .init("camera", "摄影")
    ]

    static let all = common + projects + scripts + applications

    func matches(_ query: String) -> Bool {
        name.localizedStandardContains(query) || id.localizedStandardContains(query)
    }
}

struct CategoryColor: Identifiable {
    let name: String
    let hex: String?
    let darkHex: String?
    var id: String { name }

    static let defaultColor = CategoryColor(name: "系统默认", hex: nil, darkHex: nil)

    // Open Color 的深色强调与亮色强调分别用于浅色和深色界面。
    static let palette: [Self] = [
        defaultColor,
        .init(name: "蓝色", hex: "#1971C2", darkHex: "#4DABF7"),
        .init(name: "青色", hex: "#0C8599", darkHex: "#3BC9DB"),
        .init(name: "蓝绿", hex: "#099268", darkHex: "#38D9A9"),
        .init(name: "绿色", hex: "#2F9E44", darkHex: "#69DB7C"),
        .init(name: "黄绿", hex: "#66A80F", darkHex: "#A9E34B"),
        .init(name: "靛蓝", hex: "#3B5BDB", darkHex: "#748FFC"),
        .init(name: "紫色", hex: "#6741D9", darkHex: "#9775FA"),
        .init(name: "粉色", hex: "#C2255C", darkHex: "#F783AC"),
        .init(name: "红色", hex: "#E03131", darkHex: "#FF8787"),
        .init(name: "橙色", hex: "#E8590C", darkHex: "#FFA94D"),
        .init(name: "琥珀", hex: "#F08C00", darkHex: "#FFD43B"),
        .init(name: "石墨灰", hex: "#343A40", darkHex: "#CED4DA"),
    ]

    static func tint(hex: String?, colorScheme: ColorScheme) -> Color {
        guard let hex else { return .accentColor }
        if colorScheme == .dark,
           let darkHex = palette.first(where: { $0.hex?.caseInsensitiveCompare(hex) == .orderedSame })?.darkHex,
           let dark = Color(categoryHex: darkHex) {
            return dark
        }
        return Color(categoryHex: hex) ?? .accentColor
    }
}

struct CategoryIconBadge: View {
    let icon: String
    let tint: Color
    var size: CGFloat = 34

    var body: some View {
        Image(systemName: icon)
            .font(.system(size: size * 0.48, weight: .medium))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: size * 0.23))
            .accessibilityHidden(true)
    }
}

extension Color {
    init?(categoryHex: String) {
        let hex = categoryHex.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "#", with: "")
        guard let rgb = UInt64(hex, radix: 16), rgb <= 0xFF_FF_FF else { return nil }
        self.init(
            .sRGB,
            red: Double((rgb >> 16) & 0xFF) / 255,
            green: Double((rgb >> 8) & 0xFF) / 255,
            blue: Double(rgb & 0xFF) / 255,
            opacity: 1
        )
    }
}
