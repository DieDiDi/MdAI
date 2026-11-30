# MdAI

MdAI 是一款本地 Markdown 笔记应用。把已有文件或文件夹加入笔记库，用分类和标签页组织笔记。支持源码、预览和并排编辑，保存时写回原文件。

| 平台 | 支持范围 | 构建产物 |
| --- | --- | --- |
| macOS | macOS 14 及以上，Apple Silicon 或 Intel。原生窗口、笔记管理、脚本和 Agent 插件。 | `build/MdAI.app`、`build/MdAI-macOS-<arch>.zip` |
| Windows | Windows x64。Markdown 导入、分类、搜索、标签页、源码与预览、编辑模式，以及内置的「笔记 Agent」和「笔记脚本」插件。 | `build/MdAI-Windows-x64-<version>.zip`、`build/windows-installer/MdAI-Windows-x64-<version>-Setup.exe` |

Windows 便携包解压后运行 `MdAI/MdAI.exe`，保留同目录的运行环境文件。Windows 的笔记索引和设置位于 `%APPDATA%\MdAI`。macOS 继续使用 `~/Library/Application Support/com.vibecoding.projectmanage.MdAI/`。两个平台可打开同一批 Markdown 文件，分类和文件入口目前分别保存在本机索引中。

打开笔记后，点工具栏的「编辑模式」进入预览和源码工作台。退出时会恢复当前标签先前的视图。笔记分类旁的 `N` 图标打开「笔记 Agent」，`{}` 图标打开「笔记脚本」，两个面板可以同时打开。笔记脚本支持搜索、按分类浏览和收藏。选择工作目录后，也可以直接创建 Markdown 文件。脚本用法见[笔记脚本说明](Plugins/NotesScripts/scripts/README.md)。

笔记 Agent 使用本机已配置的 CLI，在插件设置中选择。使用 ChatGPT 登录时，先在终端执行 `codex login`。如果插件提示缺少 Codex ACP 桥接，点「安装到插件私有目录」。插件会用随 Node.js 提供的 npm 安装界面标出的版本，重新检测并加载模型列表。

## 从源码构建

两个平台都需要 Node.js 24 或更新版本。先在仓库根目录安装编辑器构建依赖。

```sh
npm ci --prefix Vendor/YankNote --ignore-scripts --legacy-peer-deps
npm ci --prefix Plugins/NotesAgent
```

### macOS

需要 Xcode 或 Command Line Tools，以及和本机架构匹配的 [Yank Note 3.93.1](https://github.com/purocean/yn/releases/tag/v3.93.1)。构建从该版本获取 Electron 和原生组件，并重新构建本仓库中的编辑器源码。安装在其他位置时设置 `YANK_NOTE_RUNTIME`，需要手工选择 SDK 时向 `make` 传入 `SDK_PATH`。

```sh
make test
make package-mac
open build/MdAI.app
```

笔记 Agent 插件使用本机安装的 Node.js 和相应的命令行 Agent。

### Windows x64

下面的便携包命令可在 macOS 或 Windows 上运行。打包时会下载固定版本的官方 Windows 运行环境，校验 SHA-256，并用本仓库构建的编辑器与 MdAI 桌面入口重新打包。

```sh
npm test
npm run package:win
```

在 macOS 或 Windows 上使用 `npm run package:win:installer` 可同时生成 `build/windows-installer/` 下的 NSIS 安装包。macOS 构建使用本地临时签名，Windows 构建默认生成未签名产物。发布签名需使用项目发行者自己的证书。

## 许可证

项目许可证为 [AGPL-3.0-or-later](LICENSE)。Yank Note、Zotero Agent 等组件的上游许可证和版权声明见 [第三方代码声明](THIRD_PARTY_NOTICES.md)。
