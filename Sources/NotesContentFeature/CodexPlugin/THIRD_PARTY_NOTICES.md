# 第三方代码声明

`src/vendor/acp.ts` 和 `src/vendor/jsonrpc.ts` 来自本机 draw.io Agent 项目的 `agent/core/agent/`，参考提交为 `68afdfa`。它们源自 Zotero Agent 插件，沿用原作者的代码声明和 AGPL-3.0-or-later 许可。适配中调整了类型导入路径，其余源代码沿用。 [Zotero Agent 上游源码](https://github.com/54yyyu/zotero-mcp/tree/71df195e77f83a035a5379fec946bd4b0b41c38e/plugin)

NewApp4 的 Agent 后端定义和环境处理改编自 Zotero Agent 的 `plugin/src/agent/backends.ts`、`env.ts` 和 `runtime.ts`。Agent、模型和推理强度选择器移植自 `plugin/src/ui/pickers.ts`、`model-list.ts` 和 `styles.ts`。会话选项读取和切换逻辑参考了 `plugin/src/agent/session.ts`。

`src/vendor/skills/` 及 `src/skills.css` 移植自 Zotero Agent 的技能管理、Markdown 解析、斜杠菜单、通用 UI、样式和简体中文本地化代码。NewApp4 的技能存储改编自其 `plugin/src/zotero/skills.ts`。上述文件沿用 AGPL-3.0-or-later。 [Zotero Agent 插件源码与许可](https://github.com/54yyyu/zotero-mcp/tree/main/plugin)

设置页及其组件移植自 Zotero Agent 的 `plugin/src/ui/settings.ts`、`settings-parts.ts`、`appearance.ts`、`settings-look.ts`、`styles.ts` 和 `styles-look.ts`，并复用了 `plugin/src/locales/zh-Hans.ts` 的界面文案。PMaster4 为原组件提供本机设置、macOS 钥匙串和 Monaco 编辑范围适配。

Yank Note 使用 AGPL-3.0。侧栏通过其公开插件接口注册，宿主源码以独立参考副本保存在`Vendor/YankNote`。 [Yank Note 源码与许可](https://github.com/purocean/yn/tree/v3.93.1)

本项目随附 [AGPL-3.0 许可全文](LICENSE)。
