// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MdAI",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "MdAI", targets: ["MdAI"])],
    targets: [
        .target(name: "MdAICore"),
        .target(
            name: "CategoryUI",
            resources: [.copy("SFSymbolsPicker-LICENSE.txt"), .copy("OpenColor-LICENSE.txt")]
        ),
        .target(name: "NotesContentFeature", dependencies: ["MdAICore"], exclude: ["CodexPlugin"]),
        .target(
            name: "NotesManagerFeature",
            dependencies: ["MdAICore", "CategoryUI", "NotesContentFeature"],
            resources: [.copy("markdown-attachments.js")]
        ),
        .executableTarget(name: "MdAI", dependencies: ["NotesManagerFeature", "NotesContentFeature"]),
        .testTarget(name: "NotesManagerFeatureTests", dependencies: ["NotesManagerFeature", "MdAICore"])
    ]
)
