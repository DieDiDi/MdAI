(() => {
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
  const listMarker = /^(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
  const listItemMarker = /^(?:[-+*]|\d{1,9}[.)])[ \t]+/;
  const headingMarker = /^#{1,6}[ \t]+/;
  const horizontalRule = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
  const tableDivider = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?$/;
  const ownStyles = /^(?:(?:color:#[\dA-F]{6}|background-color:#[\dA-F]{8}|font-size:\d{1,3}px|text-decoration:underline);)+$/i;

  function formatLines(text, format) {
    let fence;
    return text.split(/(\r\n|\r|\n)/).map((line, index) => {
      if (index % 2 === 1) return line;
      const [, prefix, content] = line.match(/^([ \t]*(?:>[ \t]*)*)(.*)$/s);
      const fenceLine = content.replace(listMarker, "").match(/^(`{3,}|~{3,})(.*)$/s);
      if (fence) {
        if (fenceLine && fenceLine[1][0] === fence[0] &&
            fenceLine[1].length >= fence.length && !fenceLine[2].trim()) fence = undefined;
        return line;
      }
      if (fenceLine && (fenceLine[1][0] === "~" || !fenceLine[2].includes("`"))) {
        fence = fenceLine[1];
        return line;
      }
      if (!content.trim() || /^(?: {4}|\t)/.test(prefix) || horizontalRule.test(content) ||
          /^(?:=+|-+)[ \t]*$/.test(content) || tableDivider.test(content) ||
          /^\|.*\|[ \t]*$/.test(content)) return line;
      return prefix + format(content);
    }).join("");
  }

  function inlineFormat(text, transform) {
    return formatLines(text || "文字", line => {
      const marker = line.match(headingMarker)?.[0] ?? line.match(listMarker)?.[0] ?? "";
      const content = line.slice(marker.length);
      const suffix = (marker.startsWith("#") ? /(?:[ \t]+#+)?[ \t]*$/ : /[ \t]*$/).exec(content)[0];
      const body = content.slice(0, content.length - suffix.length);
      return body ? marker + transform(body) + suffix : line;
    });
  }

  function clearInlineFormat(text) {
    const preserved = [];
    function preserve(value) {
      return "\0" + (preserved.push(value) - 1) + "\0";
    }
    const restore = value => value.replace(/\0(\d+)\0/g, (_, index) => preserved[index]);

    // Keep literal code and Markdown link destinations out of the delimiter passes.
    const literal = /\\.|(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)|\]\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|\]\[[^\]]*\]|<!--.*?-->|(?:https?:\/\/|mailto:)[^\s<>]+|\0/gi;
    let result = text.replace(literal, (match, fence, code, offset) => {
      if (fence) {
        const padded = code.startsWith(" ") && code.endsWith(" ") && code.trim();
        return preserve(padded ? code.slice(1, -1) : code);
      }
      if (/^(?:https?:\/\/|mailto:)/i.test(match) && /[*_~]/.test(text[offset - 1] ?? "")) {
        const marker = text.slice(0, offset).match(/(?:\*+|_+|~~)$/)?.[0];
        if (marker && match.endsWith(marker)) return preserve(match.slice(0, -marker.length)) + marker;
      }
      return preserve(match);
    });

    let previous;
    do {
      previous = result;
      result = result.replace(/<span style="([^"]+)">((?:(?!<\/?span\b).)*)<\/span>/gi,
        (match, style, body) => ownStyles.test(style) ? body : match);
    } while (result !== previous);

    result = result.replace(/<\/?[a-zA-Z][^>]*>/g, tag => preserve(restore(tag)));
    return restore(clearEmphasis(result));
  }

  function clearEmphasis(text) {
    const pattern = /\*+|_+|~+/g;
    const markers = Array.from(text.matchAll(pattern), ({ 0: run, index }) => ({
      symbol: run[0], length: run.length, index,
    }));
    const openers = [];
    for (const marker of markers) {
      const { symbol, index, length } = marker;
      const before = text[index - 1] ?? " ";
      const after = text[index + length] ?? " ";
      const width = symbol === "~" ? 2 : 1;
      if (/\S/.test(before) && (symbol !== "_" || !/[\p{L}\p{N}]/u.test(after))) {
        while (marker.length >= width) {
          const match = openers.findLastIndex(opener => opener.symbol === symbol);
          if (match === -1) break;
          const opener = openers[match];
          const paired = Math.floor(Math.min(opener.length, marker.length) / width) * width;
          opener.length -= paired;
          marker.length -= paired;
          openers.length = opener.length < width ? match : match + 1;
        }
      }
      if (marker.length >= width && /\S/.test(after) &&
          (symbol !== "_" || !/[\p{L}\p{N}]/u.test(before))) openers.push(marker);
    }
    let next = 0;
    return text.replace(pattern, () => {
      const { symbol, length } = markers[next++];
      return symbol.repeat(length);
    });
  }

  function spanStyle(body, name, value) {
    const wrapper = body.match(/^<span style="([^"]+)">(.*)<\/span>$/s);
    const merge = wrapper && ownStyles.test(wrapper[1]) && !/<\/?span(?=[\s>])/i.test(wrapper[2]);
    const styles = new Map();
    if (merge) {
      for (const declaration of wrapper[1].slice(0, -1).split(";")) {
        const [property, content] = declaration.split(":");
        styles.set(property.toLowerCase(), content);
      }
    }
    styles.set(name, value);
    const declarations = Array.from(styles, ([property, content]) => `${property}:${content};`).join("");
    return `<span style="${declarations}">${merge ? wrapper[2] : body}</span>`;
  }

  function list(text, marker) {
    let index = 0;
    return formatLines(text || "列表项", line => {
      const existing = line.match(listMarker)?.[0] ?? "";
      return marker(++index, existing) + line.slice(existing.length);
    });
  }

  function heading(text, level) {
    return formatLines(text || "标题", line => {
      const body = headingMarker.test(line)
        ? line.replace(headingMarker, "").replace(/[ \t]+#+[ \t]*$/, "")
        : line.replace(listMarker, "");
      return "#".repeat(level) + " " + body;
    });
  }

  function detailsLines(title, body, indent = "") {
    // Blank lines let the preview parse Markdown inside both HTML elements.
    return ["<details>", indent + "<summary>", "", indent + title, "", indent + "</summary>", "",
      ...body, "", indent + "</details>"];
  }

  function foldHeading(text) {
    const [, firstLine, lineBreak, rest] = text.match(/^([^\r\n]*)(\r\n|\r|\n)?(.*)$/s);
    const newline = lineBreak ?? "\n";
    let title = "### 折叠标题";
    let body = text;
    if (/^ {0,3}#{1,6}[ \t]+\S/.test(firstLine)) {
      title = firstLine;
      body = rest;
    } else if (firstLine.trim() && !rest.trim()) {
      title = `### ${firstLine.trim()}`;
      body = "";
    }
    return ["", "", ...detailsLines(title, [body.trim() ? body : "在这里输入内容"]), "", ""].join(newline);
  }

  function markdownIndentWidth(indent) {
    let width = 0;
    for (const character of indent) width += character === "\t" ? 4 - width % 4 : 1;
    return width;
  }

  function foldList(text) {
    const newline = text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    const lines = text.trim() ? text.split(/\r\n|\r|\n/) : ["列表项 1", "列表项 2"];
    const firstLine = lines.find(line => line.trim());
    const isList = listItemMarker.test(firstLine.trimStart());
    const items = [];
    for (const line of lines) {
      const leading = line.match(/^[ \t]*/)[0];
      const content = line.slice(leading.length);
      const currentItem = items.at(-1);
      const marker = isList && (!currentItem || markdownIndentWidth(leading) < currentItem.indentWidth)
        ? content.match(listItemMarker)?.[0] : null;
      if (marker) {
        const prefix = leading + marker;
        const indent = prefix.replace(/[^ \t]/g, " ");
        items.push({
          prefix,
          indent,
          indentWidth: markdownIndentWidth(indent),
          title: content.slice(marker.length),
          body: [],
        });
      } else if (isList && currentItem) {
        currentItem.body.push(line);
      } else if (content.trim()) {
        items.push({ prefix: "- ", indent: "  ", indentWidth: 2, title: content.replace(listItemMarker, ""), body: [] });
      }
    }

    const isFolded = ({ title, body, indent }) => /^<details(?:[ \t][^>]*)?>[ \t]*$/i.test(title) &&
      body.some(line => line.startsWith(indent) && /^<\/details>[ \t]*$/i.test(line.slice(indent.length)));
    if (items.every(isFolded)) return text;
    const blocks = items.map(item => {
      const { prefix, title, body, indent, indentWidth } = item;
      if (isFolded(item)) return [prefix + title, ...body].join(newline);
      const label = (title.trim() || "列表项")
        .replace(/^([`~])(?=\1{2})/, "\\$1")
        .replace(/<\/?(?:details|summary)(?=[\s>])/gi, "\\$&");
      const content = body.some(line => line.trim())
        ? body.map(line => {
          const leading = line.match(/^[ \t]*/)[0];
          return line.trim() && markdownIndentWidth(leading) < indentWidth ? indent + line : line;
        })
        : [indent + "在这里输入内容"];
      const [opening, ...inner] = detailsLines(label, content, indent);
      return [prefix + opening, ...inner].join(newline);
    });
    return ["", "", ...blocks, "", ""].join(newline);
  }

  function backtickFence(text, minimumLength) {
    let length = minimumLength;
    for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
    return "`".repeat(length);
  }

  function code(body) {
    const fence = backtickFence(body, 1);
    const padding = /^`|`$/.test(body) ? " " : "";
    return fence + padding + body + padding + fence;
  }

  function codeBlock(text) {
    const body = text || "在这里输入代码";
    const newline = body.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    const fence = backtickFence(body, 3);
    const closingBreak = /[\r\n]$/.test(body) ? "" : newline;
    return newline + fence + newline + body + closingBreak + fence + newline;
  }

  function quote(text) {
    const lines = (text || "引用内容").split(/(\r\n|\r|\n)/);
    return lines.map((line, index) => {
      if (index % 2 === 1 || (!line && index === lines.length - 1)) return line;
      return line ? `> ${line}` : ">";
    }).join("");
  }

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
    { id: "bold", label: "加粗", mark: "B", transform: text => inlineFormat(text, body => `**${body}**`) },
    { id: "italic", label: "斜体", mark: "𝑰", transform: text => inlineFormat(text, body => `*${body}*`) },
    {
      id: "underline", label: "下划线", mark: "U̲",
      transform: text => inlineFormat(text, body => spanStyle(body, "text-decoration", "underline")),
    },
    { id: "strike", label: "删除线", mark: "S̶", transform: text => inlineFormat(text, body => `~~${body}~~`) },
    { id: "code", label: "行内代码", mark: "<>", transform: text => inlineFormat(text, code) },
    {
      id: "clear-format", label: "清除格式", mark: "A×", group: "text",
      transform: text => text ? inlineFormat(text, clearInlineFormat) : text,
    },
    { id: "heading2", label: "二级标题", mark: "H2", transform: text => heading(text, 2) },
    { id: "heading3", label: "三级标题", mark: "H3", transform: text => heading(text, 3) },
    { id: "fold-heading", label: "折叠标题", mark: "▸H", transform: foldHeading },
    { id: "quote", label: "转引用", mark: "❞", transform: quote },
    { id: "code-block", label: "可复制代码块", mark: "</>", transform: codeBlock },
    { id: "bullet", label: "无序列表", mark: "•", transform: text => list(text, () => "- ") },
    { id: "ordered", label: "有序列表", mark: "1.", transform: text => list(text, index => `${index}. `) },
    { id: "fold-list", label: "折叠列表", mark: "▸•", transform: foldList },
    {
      id: "task", label: "任务列表", mark: "☐",
      transform: text => list(text, (_, existing) => /\[[xX]\]/.test(existing) ? "- [x] " : "- [ ] "),
    },
    {
      id: "summary", label: "插入小结", mark: "{{}}",
      transform(text) {
        return summaryTemplate.replaceAll("{{内容}}", () => text || "小结内容");
      },
    },
  ];
})();
