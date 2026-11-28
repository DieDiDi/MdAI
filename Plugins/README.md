# PMaster 笔记插件

笔记分类右边的图标栏显示已发现的插件。点击图标打开或收起面板，鼠标停留可查看插件名称。正文两侧各可打开一个插件。笔记 Agent 在图标栏旁边，笔记脚本在正文右侧。右键图标可以退出已打开的插件。底部拼图菜单用于添加目录、打开用户插件文件夹和重新扫描。

内置插件从项目的 `Plugins/` 打包。用户插件可以放在 `~/Library/Application Support/com.vibecoding.projectmanage.MdAI/Plugins/` 下，每个插件使用一个子目录。开发时可通过「添加插件目录」关联正在编辑的源码目录。

## 清单

```json
{
  "id": "example-note-panel",
  "name": "示例笔记面板",
  "apiVersion": 1,
  "slot": "notes.sidebar.right",
  "icon": "doc.text",
  "preferredWidth": 260,
  "entry": "index.html",
  "permissions": ["notes.readActive"]
}
```

`entry` 是插件目录里的 HTML 文件。`icon` 使用 SF Symbols 名称，`preferredWidth` 是侧栏的建议宽度。面板只需显示界面时可以省略 `permissions`。

`slot` 设为 `notes.sidebar.left` 时，面板在插件图标栏旁边。设为 `notes.sidebar.right` 或省略时，面板在正文右侧。

插件可用 `iconAsset` 指定栏内图标，用 `iconAssetDark` 指定深色模式图标。两项都是插件目录内 PNG、PDF 或 SVG 文件的相对路径。深色模式优先使用 `iconAssetDark`，其次使用 `iconAsset`。图标无法读取时使用 `icon` 指定的 SF Symbol。随应用打包时，也应将图标文件加入 `packageFiles`。

## 笔记接口

页面可在主框架中调用 `window.webkit.messageHandlers.notesPlugin.postMessage({ method, params })`，结果用 Promise 返回。接口要求在清单里声明下面对应的权限。

| 方法 | 权限 | 结果或参数 |
|---|---|---|
| `getHostInfo` | 公开 | 插件 ID、名称、接口版本和权限 |
| `getActiveDocument` | `notes.readActive` | `document` 包含未保存正文、选区和写入能力。`editableSelection`、`canEditCursor` 和 `canEditDocument` 指示可用范围。相应版本由 `selectionRevision`、`cursorRevision` 和 `documentRevision` 表示 |
| `getSelection` | `notes.readSelection` | 用 `scope` 选择 `selection`、`cursor` 或 `document`，返回 `{text,token,documentID,selectionRevision,scope,position?}`。省略 `scope` 时沿用格式脚本行为，`requireNonempty:true` 等同选区范围 |
| `replaceSelection` | `notes.replaceSelection` | 参数为 `{token,text}`，提交一次可撤销的修改 |
| `getSettings`、`chooseDirectory` | `notes.create` | 插件自己的新笔记工作目录 |
| `createNote` | `notes.create` | 参数为 `{title,markdown?}`，文件登记到笔记树根层 |

光标范围返回空文本以及 `position` 里的行列和附近原文，用于插入内容。整篇范围仅用于未被截断的文档。`replaceSelection` 只写入令牌捕获的编辑范围，并保留编辑器撤销记录。

当选区来自预览时，`selectionSource` 为 `preview`，`selection` 是渲染出来的文字。无法定位源码的预览选区会返回 `previewUnmapped: true`，可用于问答。可编辑预览的 `getSelection` 返回实际 Markdown，视觉文字与原始 Markdown 可能不同。

主页面可监听 `pmaster-note-context-change` 事件。事件没有正文或选区数据，收到后用 `getActiveDocument` 读取最新状态。

## 本地服务

服务型插件把清单的 `entry` 设为本机 HTTP 路径，例如 `/`，并增加 `"service": {"runtime":"node","entry":"server.mjs"}`。PMaster 在第一次打开面板时用 Node.js 24 或更新版本启动此脚本。

脚本从环境变量 `PMASTER_PLUGIN_DATA_DIR` 获取按插件 ID 分隔的持久目录。服务在 `127.0.0.1` 上监听一个端口，并将 `{"url":"http://127.0.0.1:端口/"}` 原子写入 `PMASTER_PLUGIN_READY_FILE`。退出时，插件可以用标准输入关闭或进程终止信号清理自身会话。

重载按钮重新加载面板。修改服务代码后，在图标的右键菜单退出插件再打开，即可启动新版本。需要随应用包分发的项目插件可以在清单填写 `packageFiles`，列出相对于插件根目录的文件和目录。
