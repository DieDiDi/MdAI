(() => {
  const { inlineFormat, clearInlineFormat, spanStyle, list, heading, fold, foldBlock,
    code, codeBlock, codeGroup, quote } = window.notesScriptMarkdown;

  const summaryTemplate = "### 小结\n\n{{内容}}";
  const highlightColors = [
    { label: "红色", value: "#D54C5A" },
    { label: "橙色", value: "#B66822" },
    { label: "绿色", value: "#21845A" },
    { label: "蓝色", value: "#3674CC" },
    { label: "紫色", value: "#8756C3" },
    { label: "灰色", value: "#727889" },
  ];
  const colors = [
    ...highlightColors,
    { label: "粉色", value: "#C84382" },
    { label: "琥珀色", value: "#B68113" },
    { label: "橄榄绿", value: "#788524" },
    { label: "青绿色", value: "#228C83" },
    { label: "天蓝色", value: "#2188AD" },
    { label: "靛蓝色", value: "#605AC0" },
    { label: "棕色", value: "#985F46" },
    { label: "石板灰", value: "#637491" },
  ];
  const fontSize = { min: 12, max: 32, initial: 16 };

  window.notesScriptFormatting = {
    colors,
    highlightColors,
    fontSize,
    setColor(text, value) {
      return colors.some(color => color.value === value)
        ? inlineFormat(text, body => spanStyle(body, "color", value)) : text;
    },
    setSize(text, value) {
      return Number.isInteger(value) && value >= fontSize.min && value <= fontSize.max
        ? inlineFormat(text, body => spanStyle(body, "font-size", `${value}px`)) : text;
    },
    setHighlight(text, value) {
      return highlightColors.some(color => color.value === value)
        ? inlineFormat(text, body => spanStyle(body, "background-color", `${value}48`)) : text;
    },
  };

  window.notesScriptCommands = [
    {
      id: "bold", group: "text", label: "加粗", mark: "B",
      description: "用两个星号包住选中的文字，在预览中显示为粗体。",
      transform: text => inlineFormat(text, body => `**${body}**`),
    },
    {
      id: "italic", group: "text", label: "斜体", mark: "𝑰",
      description: "用一个星号包住选中的文字，在预览中显示为斜体。",
      transform: text => inlineFormat(text, body => `*${body}*`),
    },
    {
      id: "underline", group: "text", label: "下划线", mark: "U̲",
      description: "给选中的文字添加下划线。",
      transform: text => inlineFormat(text, body => spanStyle(body, "text-decoration", "underline")),
    },
    {
      id: "strike", group: "text", label: "删除线", mark: "S̶",
      description: "用两个波浪号包住选中的文字，在预览中显示删除线。",
      transform: text => inlineFormat(text, body => `~~${body}~~`),
    },
    {
      id: "code", group: "text", label: "行内代码", mark: "<>",
      description: "用反引号包住选中的文字，适合标记变量名、路径或短命令。",
      transform: text => inlineFormat(text, code),
    },
    {
      id: "clear-format", group: "text", label: "清除格式", mark: "A×",
      description: "去掉选区内由脚本添加的行内样式和行内代码标记，保留标题、列表、引用等段落结构。",
      transform: text => text ? inlineFormat(text, clearInlineFormat) : text,
    },
    {
      id: "heading2", label: "二级标题", mark: "H2",
      description: "将选区中的每行文字改成二级标题。没有选区时插入示例标题。",
      transform: text => heading(text, 2),
    },
    {
      id: "heading3", label: "三级标题", mark: "H3",
      description: "将选区中的每行文字改成三级标题。没有选区时插入示例标题。",
      transform: text => heading(text, 3),
    },
    {
      id: "fold-heading", label: "折叠", mark: "▸",
      description: "将选区放进可展开的折叠区。没有选区时插入折叠模板。",
      transform: fold,
    },
    {
      id: "fold-block", label: "普通折叠块", mark: "▹",
      description: "将选区放进普通折叠块，点击标题即可展开。没有选区时插入可编辑的标题和正文。",
      transform: foldBlock,
    },
    {
      id: "quote", label: "转引用", mark: "❞",
      description: "在选区的行首加上引用标记，适合摘录或补充说明。",
      transform: quote,
    },
    {
      id: "code-block", label: "可复制代码块", mark: "</>",
      description: "将选区放进 Markdown 围栏代码块。预览中可以用代码块右上角的按钮复制。",
      transform: codeBlock,
    },
    {
      id: "code-group", label: "代码组", icon: "code-group-icon",
      description: "将多个选中的围栏代码块分别转成标签页，或把普通选区放入一个代码块。",
      transform: codeGroup,
    },
    {
      id: "bullet", label: "无序列表", mark: "•",
      description: "将选区中可转换的行改成项目符号列表。",
      transform: text => list(text, () => "- "),
    },
    {
      id: "ordered", label: "有序列表", mark: "1.",
      description: "将选区中可转换的行改成从 1 开始编号的列表。",
      transform: text => list(text, index => `${index}. `),
    },
    {
      id: "task", label: "任务列表", mark: "☐",
      description: "将选区改成带复选框的任务列表，保留已有任务的勾选状态。",
      transform: text => list(text, (_, existing) => /\[[xX]\]/.test(existing) ? "- [x] " : "- [ ] "),
    },
    {
      id: "summary", label: "插入小结", mark: "{{}}",
      description: "在选区前添加「小结」标题。没有选区时插入可以填写的小结模板。",
      transform: text => summaryTemplate.replaceAll("{{内容}}", () => text || "小结内容"),
    },
  ];
})();
