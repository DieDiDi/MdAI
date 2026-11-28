# 第三方代码

- [Yank Note 3.93.1](https://github.com/purocean/yn/tree/v3.93.1) 的编辑器和本地服务位于 [`Vendor/YankNote`](Vendor/YankNote)。本项目包含修改后的集成代码，保留 [上游 AGPL 许可](Vendor/YankNote/LICENSE)及原作者声明。发行包使用 [该版本官方提供的 Electron 运行环境和平台依赖](https://github.com/purocean/yn/releases/tag/v3.93.1)。
- [Agent 侧栏声明](Sources/NotesContentFeature/CodexPlugin/THIRD_PARTY_NOTICES.md)记录了移植自 Zotero Agent 的文件和许可。笔记 Agent 依赖的 Zotero Agent 源码和许可位于 [`Plugins/NotesAgent/vendor/zotero-agent`](Plugins/NotesAgent/vendor/zotero-agent)。
- macOS 分类界面保留了 [SFSymbolsPicker](Sources/CategoryUI/SFSymbolsPicker-LICENSE.txt) 和 [Open Color](Sources/CategoryUI/OpenColor-LICENSE.txt) 的许可证与版权声明。
- Electron 和 Chromium 的第三方许可随各平台运行环境提供。npm 依赖及其版本见源码仓库中的锁文件。
