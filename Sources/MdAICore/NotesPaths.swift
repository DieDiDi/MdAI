import Foundation

public enum NotesPaths {
    public static var applicationSupport: URL {
        let files = FileManager.default
        let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support", isDirectory: true)
        return support.appendingPathComponent("com.vibecoding.projectmanage.MdAI", isDirectory: true)
    }
}
