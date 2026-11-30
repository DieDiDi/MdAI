(() => {
  const {
    alert, pairedContainer, tableFromTsv, multiLineTable, tableAlign, tableCaption, mergeTableCells,
    link, wikiLink, imageOption, mindMap, inlineAffix, blockAttribute, headingAnchor, setFlag,
    addTags, addDefinition, addMacro, diagram, container, newlineOf, linesOf, block, codeBlock,
  } = window.notesScriptMarkdown;
  const field = (name, label, value = "", options = {}) => ({ name, label, value, ...options });
  const required = (name, label, value = "", options = {}) => field(name, label, value, { required: true, ...options });
  const select = (name, label, value, choices) => field(name, label, value, { choices });
  const number = (name, label, value, min = 1, max = 10000) =>
    required(name, label, value, { type: "number", min, max });
  const define = (rank, category, id, label, mark, keywords, description, transform, options = {}) =>
    ({ rank, category, id, label, mark, keywords, description, transform, ...options });
  const document = { scope: "document" };
  const documentRange = { scope: "document", usesSelection: true };
  const title = value => value.trim();
  const identifier = (name, label, value) => required(name, label, value, { pattern: "[\\p{L}\\p{N}_\\-]+" });
  const choice = (label, value) => ({ label, value });
  const enable = [choice("开启", "true"), choice("关闭", "false")];
  const notePath = () => required("path", "笔记路径", "", { placeholder: "项目记录" });
  const linkLabel = () => field("label", "显示文字", "", { placeholder: "留空时使用选区" });
  const filePath = (placeholder = "./资料.md") => required("path", "文件路径", "", { placeholder });
  const imageFields = () => [
    field("path", "图片路径", "", { placeholder: "使用选区中的图片或填写路径" }),
    field("alt", "替代文字", "", { placeholder: "留空时保留原文字" }),
  ];
  const diagramExamples = {
    flow: "graph LR\n  A[提交] --> B[审核]\n  B --> C[归档]",
    sequence: "sequenceDiagram\n  participant A as 客户端\n  participant B as 服务端\n  A->>B: 提交请求\n  B-->>A: 返回结果",
    gantt: "gantt\n  title 发布计划\n  dateFormat YYYY-MM-DD\n  section 准备\n  校对 :review, 2026-12-01, 2d\n  发布 :after review, 1d",
    plantuml: '@startuml\nactor "用户" as User\nparticipant "系统" as System\nUser -> System: 提交\nSystem --> User: 确认\n@enduml',
    echarts: [
      "chart.setOption({",
      "  xAxis: { type: 'category', data: ['一月', '二月', '三月'] },",
      "  yAxis: { type: 'value' },",
      "  series: [{ type: 'bar', data: [12, 18, 15] }]",
      "})",
    ].join("\n"),
  };

  function pair(text, type, fields) {
    const item = type === "group" ? "group-item" : "col";
    const secondTitle = (type === "group" && fields.defaultTab === "second" ? "*" : "") + title(fields.second);
    return pairedContainer(text, type, { info: item + " " + title(fields.first), body: "第一部分内容" },
      { info: item + " " + secondTitle, body: "第二部分内容" }, fields.layout === "split");
  }

  function pairFields(first, second) {
    return [
      required("first", "第一部分标题", first),
      required("second", "第二部分标题", second),
      select("layout", "选区分配", "split", [choice("按第一个空行分开", "split"), choice("全部放在第一部分", "first")]),
    ];
  }

  function toc(text, values) {
    const levels = [...new Set(values.levels.split(/[,，\s]+/).filter(Boolean).map(Number))].sort();
    if (!levels.length || levels.some(level => !Number.isInteger(level) || level < 1 || level > 6)) {
      throw new Error("请输入 1–6 之间的标题级别，用逗号分隔。");
    }
    const newline = newlineOf(text);
    const contents = '[toc]{type: "' + values.style + '", level: [' + levels.join(",") + "]}";
    return block(contents + (text ? newline.repeat(2) + text : ""), newline);
  }

  function secondLineCode(text, language, example, marker) {
    return text.trimStart().startsWith(marker) ? diagram(text, language, example) :
      diagram(text, language, example, marker);
  }

  function flowchart(text) {
    const lines = linesOf(text).filter(line => line.trim());
    const first = lines.find(line => !line.trimStart().startsWith("%%"));
    if (!first || /^\s*(?:graph|flowchart)\s+(?:LR|RL|TD|TB|BT)\b/.test(first)) {
      return diagram(text, "mermaid", diagramExamples.flow);
    }
    if (lines.some(line => /(?:-->|---|==>|-.->)/.test(line))) {
      return diagram("graph LR" + newlineOf(text) + text, "mermaid", diagramExamples.flow);
    }
    const steps = lines.map((line, index) => {
      const label = line.replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/, "").trim()
        .replaceAll("#", "#35;").replaceAll('"', "#quot;");
      return "step" + (index + 1) + '["' + label + '"]';
    });
    return diagram("graph LR" + newlineOf(text) + "  " + steps.join(" --> "), "mermaid", diagramExamples.flow);
  }

  function attachChart(text, path, label, type) {
    return block(link(text, path, label || (text.trim() ? "" : type === "drawio" ? "Draw.io 图" : "工作表")) +
      '{link-type="' + type + '"}');
  }

  function macroLiteral(value) {
    // Prevent an embedded macro delimiter from closing the expression early.
    return JSON.stringify(value.trim()).replaceAll("=", "\\u003d");
  }

  window.notesScriptCatalog = [
    define(1, "layout", "alert", "提示框", "!", "GitHub Alerts callout NOTE TIP WARNING CAUTION IMPORTANT", "把选中段落变成 GitHub 风格的提示框。",
      (text, { kind }) => alert(text, kind), {
        fields: [select("kind", "提示框样式", "TIP", [
          choice("提示", "TIP"), choice("备注", "NOTE"), choice("重要", "IMPORTANT"), choice("警告", "WARNING"), choice("小心", "CAUTION"),
        ])],
      }),
    define(2, "table", "tsv-table", "制表符转表格", "▦", "Excel TSV 表格生成 粘贴转换", "选中粘贴好的制表符数据，生成有表头的 Markdown 表格。",
      (text, { headers }) => tableFromTsv(text, headers), {
        fields: [select("headers", "表头", "first", [choice("使用选区的第一行", "first"), choice("生成列名并保留全部数据", "numbered")])],
      }),
    define(3, "layout", "text-tabs", "文字标签页", "▣", "group group-item 选项卡 切换 文本分组", "添加两页可切换的文字区，适合并列方案和多个版本。",
      (text, values) => pair(text, "group", values), {
        fields: [...pairFields("方案 A", "方案 B"), select("defaultTab", "默认打开", "first", [choice("第一页", "first"), choice("第二页", "second")])],
      }),
    define(4, "layout", "columns", "双栏对照", "◫", "row col 分栏 并排 before after", "把两个部分并排放在一行，适合原文和译文或前后对照。",
      (text, values) => pair(text, "row", values), { fields: pairFields("修改前", "修改后") }),
    define(5, "document", "toc", "自动目录", "≡", "[toc] 索引 TOC 大纲 标题层级", "在光标处插入目录。选区有内容时，目录放在选区之前。", toc, {
      fields: [
        select("style", "目录类型", "ol", [choice("编号目录", "ol"), choice("无序目录", "ul")]),
        required("levels", "标题级别", "2,3", { placeholder: "例如 1,2,3" }),
      ],
    }),
    define(9, "links", "wiki-heading", "笔记章节链接", "#↗", "Wiki link 双链 跨笔记 标题 链接", "链接到另一篇笔记或它的某个标题，选区可作为显示文字。",
      (text, values) => wikiLink(text, values.path, values.heading ? "#" + title(values.heading).replace(/^#+\s*/, "") : "", values.label), {
        fields: [notePath(), field("heading", "章节名或锚点"), linkLabel()],
      }),
    define(10, "media", "image-width", "图片宽度", "↔", "缩放 尺寸 imsize 截图 px", "调整选中的 Markdown 图片宽度，也可输入路径插入图片。",
      (text, values) => imageOption(text, values.path, values.alt, "", values.width), {
        fields: [number("width", "宽度（像素）", 480, 1, 9999), ...imageFields()],
      }),
    define(11, "diagram", "flowchart", "Mermaid 流程图", "⇢", "流程 graph flowchart", "把步骤列表转换成流程图，或包裹已有源码。预览需启用 Mermaid 扩展。", flowchart),
    define(12, "text", "native-mark", "原生高亮", "▰", "== mark 荧光 重点", "使用 Yank Note 的等号高亮标记处理选区。",
      text => inlineAffix(text, "重点", "==")),
    define(13, "layout", "callout-container", "带标题的提示容器", "⚑", "tip warning danger 容器 警告 提示框", "用可自定义标题的 Markdown 容器标记说明。", (text, values) =>
      container(text.trim() ? text : "写下说明。", values.kind + " " + title(values.title)), {
      fields: [
        select("kind", "样式", "tip", [choice("提示", "tip"), choice("警告", "warning"), choice("危险", "danger")]),
        required("title", "标题", "提示"),
      ],
    }),
    define(14, "table", "multiline-table", "表格内多行列表", "▤", "单元格 列表 multiline multimarkdown", "把选区中的每行放进表格的同一个单元格，生成多行列表。", multiLineTable),
    define(15, "text", "copy-text", "点击复制文字", "▢", "copy-inner-text Ctrl Cmd 路径 复制", "给选区加上 Ctrl/Cmd 加点击复制的标记。",
      text => inlineAffix(text, "编号 A017", "**", "**{.copy-inner-text}")),
    define(16, "diagram", "mind-map", "列表转思维导图", "⌘", "mindmap 脑图 缩进列表", "将选中的缩进列表转成思维导图。", mindMap),
    define(17, "links", "footnote", "插入脚注", "⁎", "footnote 备注 注释 引文", "在选区后添加脚注编号，并把定义写到文末。",
      (text, values, range) => addDefinition(text, range, values.key, values.body, true), {
        ...documentRange,
        fields: [identifier("key", "脚注名称", "注"), required("body", "脚注内容", "", { type: "textarea" })],
      }),
    define(18, "code", "language-code", "指定语言的代码块", "‹›", "json yaml python js bash 代码高亮 围栏", "把选区放入指定语言的围栏代码块。",
      (text, { language }) => codeBlock(text || "\n", language.trim()), {
        fields: [required("language", "语言", "text", { pattern: "[A-Za-z0-9_+.#\\-]+", placeholder: "text、json、js、bash 等" })],
      }),
    define(19, "document", "wrap-code", "代码自动换行", "↵", "wrapCode front matter YAML 代码块", "更新整篇笔记的代码换行设置，保留现有正文和其他属性。",
      (text, values) => setFlag(text, "wrapCode", values.enabled === "true"), { ...document, fields: [select("enabled", "自动换行", "true", enable)] }),
    define(20, "links", "markdown-link", "Markdown 链接", "↗", "URL 超链接 外链 相对路径", "用选中的文字和输入的地址创建链接。",
      (text, values) => link(text, values.url, values.label), {
        fields: [required("url", "地址或相对路径", "", { placeholder: "./项目.md" }), linkLabel()],
      }),
    define(21, "diagram", "sequence", "Mermaid 时序图", "⇄", "sequenceDiagram 交互 请求 时序", "添加时序图，记录请求和响应。预览需启用 Mermaid 扩展。", text => diagram(text, "mermaid", diagramExamples.sequence)),
    define(22, "table", "table-align", "表格列对齐", "≣", "align 左对齐 居中 右对齐", "选中整个表格，再设置某一列的对齐方式。",
      (text, values) => tableAlign(text, values.column, values.alignment), {
        fields: [
          number("column", "列号（从 1 开始）", 1),
          select("alignment", "对齐方式", "right", [choice("右对齐", "right"), choice("居中", "center"), choice("左对齐", "left")]),
        ],
      }),
    define(23, "table", "table-caption", "表格标题", "⊞", "caption 表名 表格说明", "选中整个表格，插入或更新表格下方的标题。",
      (text, { caption }) => tableCaption(text, caption), { fields: [required("caption", "表格标题", "检查表")] }),
    define(24, "table", "merge-cells", "合并表格单元格", "⊡", "colspan rowspan 合并 横向 纵向", "选中完整表格后按正文行列合并单元格，保留各格的文字。",
      (text, values) => mergeTableCells(text, values.row, values.column, values.span, values.direction), {
        fields: [
          select("direction", "方向", "column", [choice("横向合并", "column"), choice("纵向合并", "row")]),
          number("row", "正文行号", 1), number("column", "列号", 1), number("span", "合并格数", 2, 2),
        ],
      }),
    define(25, "links", "wiki-line", "笔记行列链接", "↳", "Wiki link 跳转 行号 定位", "链接到另一篇笔记的指定行和列。",
      (text, values) => wikiLink(text, values.path, ":" + values.line + "," + values.column, values.label), {
        fields: [notePath(), number("line", "行号", 1, 1, 1000000), number("column", "列号", 1), linkLabel()],
      }),
    define(26, "links", "heading-anchor", "章节固定锚点", "#", "anchor ID 目录 章节链接", "给选中的标题设置固定 ID，保持原有属性。",
      (text, { id }) => headingAnchor(text, id), { fields: [identifier("id", "锚点 ID", "section")] }),
    define(27, "document", "document-tags", "添加笔记标签", "#", "tags front matter YAML 分类 标签", "往文首的标签集合追加标签，保留原标签并自动去重。",
      (text, { tags }) => addTags(text, tags), {
        ...document, fields: [required("tags", "标签（逗号分隔）", "", { placeholder: "项目, 待整理" })],
      }),
    define(28, "diagram", "math-inline", "行内公式", "ƒ", "KaTeX LaTeX 数学 公式", "把选中的公式写成行内 KaTeX。",
      text => inlineAffix(text, "E=mc^2", "$")),
    define(29, "diagram", "math-block", "独立公式块", "∑", "KaTeX LaTeX display 数学 公式", "给选区加上独立的 KaTeX 公式围栏。",
      text => {
        const body = text.trim() ? text.trim() : "\\frac{a}{b}";
        const newline = newlineOf(body);
        return block(["$$", body, "$$"].join(newline), newline);
      }),
    define(30, "media", "image-white", "图片白底", "▧", "bgw 透明 SVG 浅色 白色背景", "给透明图片加白底，保留路径中的其他选项。",
      (text, values) => imageOption(text, values.path, values.alt, ".bgw"), { fields: imageFields() }),
    define(31, "media", "image-inline", "行内图片", "▸", "inline 图片 图标 表情", "让选中的图片随文字在同一行排版。",
      (text, values) => imageOption(text, values.path, values.alt, ".inline"), { fields: imageFields() }),
    define(32, "links", "reference-link", "引用式链接", "↪", "reference link URL 引用链接 文末", "把选区变为引用链接，在文末插入可复用的链接地址。",
      (text, values, range) => addDefinition(text, range, values.key, "<" + values.url.trim().replace(/[<>\s]/g, character => encodeURIComponent(character)) + ">", false), {
        ...documentRange, fields: [identifier("key", "引用名称", "资料"), required("url", "地址或相对路径", "")],
      }),
    define(33, "layout", "section", "带边框的独立区块", "□", "section 卡片 边框 摘要", "把选区包成带边框、带标题的区块。",
      (text, { title: name }) => container(text.trim() ? text : "在这里填写正文。", "section " + title(name)),
      { fields: [required("title", "区块标题", "小结")] }),
    define(34, "document", "heading-number", "标题自动编号", "1.", "headingNumber front matter YAML 编号 大纲", "更新整篇笔记的标题编号设置。",
      (text, { enabled }) => setFlag(text, "headingNumber", enabled === "true"),
      { ...document, fields: [select("enabled", "标题编号", "true", enable)] }),
    define(35, "diagram", "gantt", "Mermaid 甘特图", "▥", "gantt 排期 工期 时间线", "插入发布排期模板或包裹甘特图源码。预览需启用 Mermaid 扩展。", text => diagram(text, "mermaid", diagramExamples.gantt)),
    define(36, "print", "print-page", "打印时另起一页", "⇟", "new-page PDF 导出 分页 另起", "让选中的内容在打印或导出 PDF 时从下一页开始。",
      text => blockAttribute(text, "new-page", "## 附录")),
    define(37, "print", "print-together", "打印时保持整块", "⊡", "avoid-page-break PDF 导出 防止分页", "标记不希望被打印分页切开的内容。",
      text => blockAttribute(text, "avoid-page-break", "签字区")),
    define(38, "print", "skip-print", "打印时隐藏", "◌", "skip-print PDF 导出 仅预览 不打印", "在打印和导出 PDF 时跳过选中的备注。",
      text => blockAttribute(text, "skip-print", "内部备注")),
    define(39, "print", "skip-export", "HTML 导出时隐藏", "⊘", "skip-export 拷贝 HTML 忽略", "导出或复制 HTML 时跳过选中的内容。",
      text => blockAttribute(text, "skip-export", "编辑提示")),
    define(40, "layout", "text-align", "段落对齐", "≡", "text-left text-center text-right 左对齐 居中 右对齐", "设置选区在预览中的段落对齐方式。",
      (text, { alignment }) => blockAttribute(text, "text-" + alignment), {
        fields: [select("alignment", "对齐方式", "center", [choice("居中", "center"), choice("左对齐", "left"), choice("右对齐", "right")])],
      }),
    define(41, "text", "script-position", "上标与下标", "x²", "sup sub 角标 化学式", "将选区变成上标或下标。长文本里的空格会转义。",
      (text, { position }) => {
        const marker = position === "sup" ? "^" : "~";
        return window.notesScriptMarkdown.inlineFormat(text || "2", body => marker +
          body.replace(/[ \\^~]/g, "\\$&") + marker);
      }, { fields: [select("position", "位置", "sup", [choice("上标", "sup"), choice("下标", "sub")])] }),
    define(42, "text", "abbreviation", "术语缩写释义", "Aa", "abbr 术语 缩写 SLA 悬停", "为术语添加缩写定义。选中的单行文字可以用作术语。",
      (text, values) => {
        const term = values.term.trim() || text.trim();
        if (!term || /[\r\n\[\]]/.test(term)) throw new Error("请输入一行不含方括号的术语。");
        return block("*[" + term + "]: " + values.meaning.trim() + (text ? "\n\n" + text : ""));
      }, { fields: [field("term", "术语", "", { placeholder: "留空时使用选区" }), required("meaning", "释义")] }),
    define(43, "diagram", "plantuml", "PlantUML 图", "⇆", "UML 时序 端点 graphviz", "插入 PlantUML 图源。预览使用 MdAI 中配置的 PlantUML 端点。",
      text => diagram(text, "plantuml", diagramExamples.plantuml)),
    define(44, "media", "drawio", "嵌入 Draw.io 图", "◇", "drawio diagrams.net 架构图 文件", "链接到已有 Draw.io 文件。预览需启用 Drawio 扩展。",
      (text, values) => attachChart(text, values.path, values.label, "drawio"),
      { fields: [filePath("./架构.drawio"), linkLabel()] }),
    define(45, "media", "luckysheet", "嵌入 Luckysheet", "▦", "表格 工作表 电子表格 文件", "链接到已有 Luckysheet 工作表。预览需启用 Luckysheet 扩展。",
      (text, values) => attachChart(text, values.path, values.label, "luckysheet"),
      { fields: [filePath("./统计.luckysheet"), linkLabel()] }),
    define(46, "diagram", "echarts", "ECharts 数据图表", "▂", "chart 数据 可视化 柱状图", "包裹 ECharts 代码或插入柱状图示例。安全预览中显示源码。",
      text => secondLineCode(text, "js", diagramExamples.echarts, "// --echarts--")),
    define(47, "code", "raw-html", "原始 HTML 区块", "◇", "html container 原始HTML 进度条", "插入原始 HTML 区块。渲染取决于宿主的 HTML 与安全设置。",
      text => container(text.trim() ? text : '<progress value="3" max="5"></progress>', "html")),
    define(48, "document", "include-macro", "引用另一篇笔记内容", "⊕", "include macro 高级版 transclusion 宏 复用", "在选区插入引用宏并启用 enableMacro。预览取决于宿主的宏权限。",
      (text, { path }, range) => addMacro(text, range, "[= $include(" + macroLiteral(path) + ", true) =]"),
      { ...documentRange, fields: [filePath("./通用说明.md")] }),
    define(49, "document", "sequence-macro", "图表自动编号", "№", "$seq macro 图编号 表编号 高级版 宏", "插入文档内计数器并启用 enableMacro。预览取决于宿主的宏权限。",
      (text, { prefix }, range) => {
        const body = text.slice(range.start, range.end);
        return addMacro(text, range, "[= $seq(" + macroLiteral(prefix) + ") =]" + (body ? " " + body : ""));
      }, { ...documentRange, fields: [required("prefix", "编号前缀", "图-")] }),
    define(50, "code", "runnable-code", "可运行的 JavaScript", "▷", "--run-- 运行 执行 js 计算 控制台", "插入带运行标记的代码块。运行按钮由宿主提供，受安全预览限制。",
      text => secondLineCode(text, "js", "console.log(2 + 2)", "// --run--")),
  ];
})();
