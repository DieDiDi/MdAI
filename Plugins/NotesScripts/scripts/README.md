# 使用和编辑笔记脚本

在 MdAI 左侧点击花括号，打开右边的「笔记脚本」。搜索支持名称、中文关键词和英文语法名，例如 `表格`、`TSV`、`code-group`。也可以按分类浏览。右键点击脚本图标可收藏或取消收藏，键盘可用 Shift+F10。收藏写入 MdAI 的插件数据目录，重载插件后仍可使用。

- 在源码或并排模式中选择文字，再点击脚本。没有选区时，插入类脚本在光标处执行。
- 需要参数的脚本会先打开设置表单。脚注、引用式链接和宏会同时修改正文与文档配置或文末定义。
- 「颜色与字号」包含文字颜色、背景高亮和字号。右上角的加号和文件夹用于新建 Markdown 和选择工作目录。
- Mermaid、Draw.io 和 Luckysheet 预览需要启用相应扩展。Draw.io 和 Luckysheet 命令使用已有文件，PlantUML 预览使用宿主设置的端点。
- 宏、ECharts、原始 HTML 和可运行代码受宿主的安全预览与权限限制。脚本生成相应 Markdown，预览和执行由 MdAI 处理。

如果从旧侧栏升级，请完整重启一次 MdAI，使新增的本地收藏服务随清单加载。以后修改命令或样式，可在侧栏顶部点 **↻ 重新载入插件**。

## 编辑脚本目录

把这个 `scripts` 文件夹添加到 Codex 工作区，即可集中编辑以下文件。

| 文件 | 用途 |
|---|---|
| `custom-commands.js` | 添加自己的脚本。文件里有一条可启用的复盘模板示例。 |
| `commands.js` | 编辑原有内置命令、色板和字号范围。 |
| `catalog.js` | 编辑新增的 Yank Note 命令、搜索关键词和参数。 |
| `markdown.js`、`advanced-markdown.js` | 编辑多个命令共用的 Markdown 转换函数。 |

## 添加脚本

在 `custom-commands.js` 的数组里添加一项，也可以先取消示例的注释。

```js
{
  id: "meeting-template",
  label: "插入会议记录",
  mark: "会",
  description: "插入会议记录和待办清单，并将选中的文字放在会议记录下面。",
  transform: text => `### 会议记录\n\n${text || "填写会议内容"}\n\n### 待办\n\n- [ ] `,
},
```

- `id` 在内置和自定义脚本中必须唯一。
- `mark` 是列表图标，建议用一到两个字或符号。悬停或键盘聚焦会更新底部固定说明区，移开后保留最近一条说明。
- 不设置分类时，自定义命令放在「自定义」区。原有 `group: "text"` 仍放进「文字格式」。也可设置 `category`，可用值为 `text`、`layout`、`table`、`code`、`links`、`media`、`diagram`、`document`、`print`、`custom`。
- 可用 `keywords` 追加搜索词。多个词用空格隔开。
- `transform(text)` 接收 Markdown 选区。没有选区时传入空字符串。返回的字符串会替换选区或插到光标处，返回原字符串时保持原文。
- 可以在自定义脚本中用 `window.notesScriptMarkdown` 调用共用函数。例如 `inlineFormat(text, transform)` 会保留标题、列表等 Markdown 行前缀，再处理行里的文字。

右键点击 MdAI 左侧的花括号图标，选择「打开插件目录」，也可以找到这个文件夹。
