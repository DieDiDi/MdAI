# 笔记 Agent

这是一个独立的笔记 Agent 插件。聊天界面、来源标签、消息渲染、历史与 ACP 会话使用本目录中移植的 Zotero Agent 代码。插件维护自己的服务、设置和会话记录。

## 在 PMaster 笔记页打开

构建后，在 PMaster 的笔记页从插件入口打开「笔记 Agent」。宿主按清单启动 Node.js 服务，并通过「当前笔记」权限传递打开的文档和选区。需要本机安装 Node.js 24 或更新版本。

在笔记源码或渲染预览里选中文字，选区会出现在输入框上方，点击可展开，点 × 可移除引用。输入框底部可选「自动、选区、光标处、整篇、仅问答」。「自动」优先使用选区，明确要求在光标处插入时会使用光标，其余情况下使用整篇。预览选区只有定位到 Markdown 源码后才能写入，无法定位时显示「源码未定位」，仍可围绕所选文字提问。支持 HTTP MCP 的 Codex、Claude Code 和 Custom 能把修改提交到本轮编辑范围。修改可在编辑器中撤销；如果等待期间编辑目标已变化，PMaster 会拒绝写入。

内嵌版的会话和设置存放在 `~/Library/Application Support/com.vibecoding.projectmanage.MdAI/PluginData/notes-agent/`。浏览器预览可以使用项目目录下的独立配置。

## 独立运行

在当前目录使用 Node.js 24 或更新版本执行：

```sh
npm install
npm run build
npm start
```

在浏览器打开终端显示的本机地址，默认是 `http://127.0.0.1:43178/`。点击「添加笔记」或把多篇 Markdown 拖到输入框，选好 Agent 后发送问题。回答可以复制，也可以保存成新的 Markdown 文件。

Agent 使用本机已经安装和登录的 CLI。Codex、Claude Code 和 pi 分别需要相应的 `codex-acp`、`claude-agent-acp` 和 `pi-acp`。OpenCode 自带 ACP。若桥接不在 `PATH`，可用 `NOTES_AGENT_CODEX_ACP`、`NOTES_AGENT_CLAUDE_ACP` 和 `NOTES_AGENT_PI_ACP` 指定路径。

Codex 设置会显示桥接包 `@agentclientprotocol/codex-acp`、所需版本和安装位置。缺少桥接或私有安装需要修复时，点「安装到插件私有目录」，使用本机 npm 将指定版本安装到该插件数据目录下的 `bridges`，然后重新检测并读取模型列表。

在「设置 → Agent → Custom」可接入本机已安装的 stdio ACP Agent。命令填可执行程序名或绝对路径，参数用 JSON 字符串数组，环境变量用 JSON 对象。保存后在新对话中使用。Custom 的模式由接入的程序提供，已保存的对话可在历史中阅读。

会话记录、设置与工作区存放在本目录的 `.data/`，可以用 `npm start -- --data-dir=/path/to/profile --port=43179` 运行另一套隔离环境。附带的正文随聊天请求交给所选 Agent。

## 构建笔记页适配器

独立界面构建后，用 `npm start -- --embed` 开启可配对的本地服务。适配器通过笔记页已有的 Yank Note 用户插件入口注册独立面板，使用自己的 ACP 连接。嵌入后，当前编辑器的 Markdown 和选区可出现在来源区。

```sh
node yank-note/build.mjs --token-file .data/embed-token
```

生成的 `yank-note/dist/plugin-notes-agent.js` 含有嵌入配对密钥，可在隔离的 Yank Note 配置目录里验收。更换端口时，在构建命令里指定相同的 `--origin`。将此文件安装到日常使用的 PMaster 是单独的操作。

## 源码与验证

- `vendor/zotero-agent/` 保留 Zotero Agent 的共享代码和 AGPL 许可。
- `web/`、`runtime/` 和 `yank-note/` 分别适配浏览器、独立进程和笔记页。
- `npm test` 使用模拟 Agent 验证本地接口。
