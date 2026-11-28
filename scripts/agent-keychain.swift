import Foundation
import Security

let args = CommandLine.arguments
guard args.count == 3, ["codex", "claude-code"].contains(args[2]) else { exit(64) }

// The API key travels only through the subprocess pipes. Only the notes service
// can request the value; the browser-facing endpoint gets presence or success.
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.vibecoding.projectmanage.MdAI.AgentAPIKey",
    kSecAttrAccount as String: args[2]
]

func finish(_ status: OSStatus, missingIsSuccess: Bool = false) -> Never {
    if status == errSecSuccess || (missingIsSuccess && status == errSecItemNotFound) { exit(0) }
    exit(status == errSecItemNotFound ? 44 : 1)
}

switch args[1] {
case "get":
    var query = item
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess else { finish(status) }
    guard let key = result as? Data else { exit(1) }
    FileHandle.standardOutput.write(key)
case "has":
    finish(SecItemCopyMatching(item as CFDictionary, nil))
case "set":
    let value = FileHandle.standardInput.readDataToEndOfFile()
    guard (1...4096).contains(value.count), value.allSatisfy({ (33...126).contains($0) }) else { exit(64) }
    let data: [String: Any] = [kSecValueData as String: value]
    var status = SecItemUpdate(item as CFDictionary, data as CFDictionary)
    if status == errSecItemNotFound {
        status = SecItemAdd(item.merging(data, uniquingKeysWith: { _, value in value }) as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(item as CFDictionary, data as CFDictionary)
        }
    }
    finish(status)
case "delete":
    finish(SecItemDelete(item as CFDictionary), missingIsSuccess: true)
default:
    exit(64)
}
