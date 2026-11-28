# MdAI 笔记 Agent 侧栏

在「笔记」页打开 Markdown，点击工具栏的 **Agent**。输入框下方的 Agent 菜单可切换 Codex、Claude Code、pi 和 OpenCode。首次使用默认选 Codex。菜单显示各个本地 CLI 和桥接是否可找到，连接在发送时建立。切换会保留当前窗口里的聊天记录，所选 Agent 从新的会话开始。

Codex、Claude Code 和 pi 通过编辑器工具读取未保存的 Markdown 并按授权范围提交修改。pi 使用临时扩展转发相同的编辑器工具。OpenCode 使用只读问答。各 Agent 采用各自 CLI 的现有登录。

输入框下方的菜单可同时选择 Agent、模型和推理强度。Codex 和 pi 会读取当前会话提供的模型，以及所选模型支持的强度。较长的模型列表可搜索。所选值应用到当前会话，正在回复时菜单不可操作。

| Agent | 本地命令 | 可选路径覆盖 |
| --- | --- | --- |
| Codex | `codex`、`codex-acp` | `MDAI_CODEX_PATH`、`MDAI_ACP_PATH` |
| Claude Code | `claude`、`claude-agent-acp` | `MDAI_CLAUDE_PATH`、`MDAI_CLAUDE_ACP_PATH` |
| pi | `pi`、`pi-acp` | `MDAI_PI_PATH`、`MDAI_PI_ACP_PATH` |
| OpenCode | `opencode acp` | `MDAI_OPENCODE_PATH` |

Claude Code 和 pi 的桥接也可以从本机 Zotero Agent 已安装的桥接目录找到。

## 侧栏设置

从 Agent 侧栏顶部的齿轮打开设置。布局和控件移植自 Zotero Agent 的设置页，使用 MdAI 的笔记和会话接口。

- **Agent** 可选择新会话默认使用的 Agent、模型、推理强度和笔记范围。点「显示 … 的选项」可测试本机配置并读取目录。输入框下方的菜单可以调整当前会话。
- **登录** 可为 Codex 和 Claude Code 选择订阅或 API 密钥。API 密钥通过 macOS 钥匙串保存。pi 和 OpenCode 使用各自配置的服务商。
- **外观** 包括玻璃效果、强调色、渐变或自选背景图片、字号和密度。背景图片保存在本机。
- **上下文和聊天** 包括附带选区、发送快捷键、发送后滚动、思考内容、编辑记录展开和上下文用量。
- **数据** 提供清除当前窗口的对话记录及恢复设置。恢复设置会保留已保存的密钥、技能和提示词。

## Skills 和提示词

在侧栏顶部的 **技能** 按钮或设置里的技能卡片 管理已有的 `SKILL.md` 和提示词。支持导入或粘贴 Markdown，预览、编辑和启停。导入技能文件夹时可预览随附的文本资料。输入 `/` 打开菜单，输入 `/技能名` 并补充要求即可运行。可用 `/create-skill` 请 Agent 起草技能。支持固定四个技能或提示词，在新对话里点选，或用 `⌘⌃1` 至 `⌘⌃4` 调用。

Agent 选择、侧栏偏好和技能保存在 `~/Library/Application Support/com.vibecoding.projectmanage.MdAI/NotesWindow/panel`。

## 构建

`make package` 使用项目内的 Yank Note 3.93.1 源码和已安装的同版本 Yank Note 应用，输出 `build/MdAI.app`。可用 `YANK_NOTE_RUNTIME` 指定安装路径。WebKit 侧栏从 `src/plugin.mjs` 构建，原始独立 Yank Note 插件仍保存在 `original/` 供参考。
