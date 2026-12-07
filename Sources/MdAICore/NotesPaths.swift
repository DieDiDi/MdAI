import Foundation

public enum NotesPaths {
    public static var applicationSupport: URL {
        if let profile = ProcessInfo.processInfo.environment["MDAI_PROFILE"], profile.hasPrefix("/") {
            return URL(fileURLWithPath: profile, isDirectory: true)
        }
        let files = FileManager.default
        let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support", isDirectory: true)
        return support.appendingPathComponent("com.vibecoding.projectmanage.MdAI", isDirectory: true)
    }
}
