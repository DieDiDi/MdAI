# Yank Note 面板适配

独立服务先以嵌入模式启动，然后用对应数据目录的 `embed-token` 生成插件文件。在 `Plugins/NotesAgent/` 下运行下列命令。

```sh
npm run build
npm start -- --embed
```

在另一个终端生成插件。若服务使用了其他端口，将 `--origin` 改成启动时打印的本机地址。

```sh
node yank-note/build.mjs --token-file ./.data/embed-token --origin=http://127.0.0.1:43178
```

输出为 `yank-note/dist/plugin-notes-agent.js`。此文件含本机嵌入令牌，应和数据目录一样仅用于本机。构建只生成插件文件。安装仍由测试宿主自己的扩展入口管理。

面板在 Yank Note 右栏注册为「笔记 Agent」，也可用「打开独立笔记 Agent」命令打开。它读取当前 Markdown 和未保存内容，支持引用编辑器或预览的选区。切笔记时更新来源，收起右栏时保留组件和回复流。

MdAI 允许 `about:srcdoc` 子框架，因此构建会将界面资源一起放入这个框架，用带令牌的本机连接访问新 Agent 服务。嵌入面板可获取当前笔记。手动选择本地文件和 Markdown 下载可在独立页面使用，具体取决于宿主是否开放子框架的文件选择和下载。
