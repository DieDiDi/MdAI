(() => {
  const markdown = window.notesScriptMarkdown;
  const { container, quote, codeBlock } = markdown;
  const newlineOf = text => text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const linesOf = text => text.split(/\r\n|\r|\n/);
  const escapePattern = text => text.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const escapeLabel = text => text.trim().replace(/\r\n|\r|\n/g, " ").replace(/[\\[\]]/g, "\\$&");
  const block = (text, newline = newlineOf(text)) => newline.repeat(2) + text + newline.repeat(2);
  const sampleOrSelection = (text, sample) => text.trim() ? text : sample;

  function alert(text, kind) {
    const body = sampleOrSelection(text, "写下需要读者注意的内容。");
    const newline = newlineOf(body);
    return block("> [!" + kind + "]" + newline + quote(body), newline);
  }

  function pairedContainer(text, type, first, second, split) {
    const newline = newlineOf(text);
    const separator = split && [...text.matchAll(/(?:\r\n|\r(?!\n)|(?<!\r)\n)[ \t]*(?:\r\n|\r(?!\n)|(?<!\r)\n)/g)]
      .find(match => text.slice(0, match.index).trim() && text.slice(match.index + match[0].length).trim());
    const picked = separator ? text.slice(0, separator.index) : text;
    const remainder = separator ? text.slice(separator.index + separator[0].length) : "";
    const left = container(sampleOrSelection(picked, first.body), first.info, newline).trim();
    const right = container(sampleOrSelection(remainder, second.body), second.info, newline).trim();
    return container(left + newline.repeat(2) + right, type, newline);
  }

  function readTsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      const next = text[index + 1];
      if (quoted && character === '"') {
        if (next === '"') {
          cell += character;
          index++;
        } else if (!next || /[\t\r\n]/.test(next)) {
          quoted = false;
        } else {
          cell += character;
        }
      } else if (!quoted && character === '"' && !cell && text.indexOf('"', index + 1) !== -1) {
        quoted = true;
      } else if (!quoted && character === "\t") {
        row.push(cell);
        cell = "";
      } else if (!quoted && /[\r\n]/.test(character)) {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        if (character === "\r" && next === "\n") index++;
      } else {
        cell += character;
      }
    }
    if (quoted) throw new Error("制表符数据中有未闭合的引号，请检查原始单元格。");
    if (cell || row.length || !rows.length) rows.push([...row, cell]);
    return rows;
  }

  function escapeCell(text) {
    return text.replace(/[\\|]/g, "\\$&").replace(/\r\n|\r|\n/g, "<br>");
  }

  const tableRow = cells => "| " + cells.join(" | ") + " |";

  function tableFromTsv(text, headers) {
    const newline = newlineOf(text);
    const rows = readTsv(sampleOrSelection(text, "项目\t状态\n校对\t完成"));
    const width = rows.reduce((max, row) => Math.max(max, row.length), 1);
    const pad = row => Array.from({ length: width }, (_, index) => escapeCell(row[index] ?? ""));
    const header = headers === "first" ? pad(rows.shift()) : Array.from({ length: width }, (_, index) => "列 " + (index + 1));
    const delimiter = Array.from({ length: width }, () => "---");
    return block([header, delimiter, ...rows.map(pad)].map(tableRow).join(newline), newline);
  }

  function multiLineTable(text) {
    const body = sampleOrSelection(text, "检查链接\n核对附件");
    const newline = newlineOf(body);
    const entries = linesOf(body.trim()).filter(line => line.trim()).map(line => "- " + escapeCell(line.replace(/^\s*[-*+]\s+/, "")));
    const row = entries.map((entry, index) => [index ? "" : "检查项", entry].join(" | "));
    return block(["分类 | 内容", "--- | ---", row.join(" \\" + newline)].join(newline), newline);
  }

  const pipe = /(?<!\\)(?:\\\\)*\|/g;
  function tableCells(line) {
    const cells = [];
    let start = 0;
    for (const match of line.matchAll(pipe)) {
      const end = match.index + match[0].length - 1;
      cells.push(line.slice(start, end).trim());
      start = end + 1;
    }
    cells.push(line.slice(start).trim());
    if (line.trimStart().startsWith("|")) cells.shift();
    if (start === line.trimEnd().length) cells.pop();
    return cells;
  }

  function editTable(text, edit) {
    const lines = linesOf(text);
    const separator = lines.findIndex((line, index) => index && line.includes("|") &&
      tableCells(line).length && tableCells(line).every(cell => /^:?-{1,}:?$/.test(cell)));
    if (separator < 0 || !lines[separator - 1].includes("|")) {
      throw new Error("请选中含表头和分隔行的 Markdown 表格。");
    }
    edit(lines, separator);
    return lines.join(newlineOf(text));
  }

  function tableAlign(text, column, alignment) {
    return editTable(text, (lines, separator) => {
      const cells = tableCells(lines[separator]);
      if (column > cells.length) throw new Error("选中的表格只有 " + cells.length + " 列。");
      cells[column - 1] = { left: ":---", center: ":---:", right: "---:" }[alignment];
      lines[separator] = tableRow(cells);
    });
  }

  function tableCaption(text, caption) {
    return editTable(text, (lines, separator) => {
      let end = separator + 1;
      while (end < lines.length && lines[end].trim() &&
        (lines[end].includes("|") || /\\\s*$/.test(lines[end - 1]))) end++;
      const title = "[" + escapeLabel(caption) + "]";
      if (/^\s*\[(?:\\.|[^\]])*\]\s*$/.test(lines[end] ?? "")) lines[end] = title;
      else lines.splice(end, 0, title);
    });
  }

  function layoutCells(rows, width) {
    const grid = rows.map(() => Array(width));
    const spanOf = (attrs, name) => Number(attrs.match(new RegExp("(?:^|\\s)" + name + "\\s*=\\s*[\"']?(\\d+)"))?.[1]) || 1;
    for (const [rowIndex, cells] of rows.entries()) {
      let column = 0;
      for (const cell of cells) {
        while (grid[rowIndex][column]) column++;
        const attrs = cell.value.match(/\{([^{}]*)\}\s*$/)?.[1] ?? "";
        const across = spanOf(attrs, "colspan");
        const down = spanOf(attrs, "rowspan");
        if (column + across > width || rowIndex + down > rows.length) {
          throw new Error("表格行列或现有合并范围有误，请选中完整表格。");
        }
        cell.spans = across > 1 || down > 1;
        for (let row = rowIndex; row < rowIndex + down; row++) {
          for (let col = column; col < column + across; col++) {
            if (grid[row][col]) throw new Error("表格已有相互重叠的合并范围。");
            grid[row][col] = cell;
          }
        }
        column += across;
      }
    }
    return grid;
  }

  function mergeTableCells(text, row, column, span, direction) {
    return editTable(text, (lines, separator) => {
      const body = [];
      for (let index = separator + 1; index < lines.length && lines[index].trim() && lines[index].includes("|"); index++) {
        if (/\\[ \t]*$/.test(lines[index])) throw new Error("请先将要合并的表格改为普通单行记录。");
        body.push(tableCells(lines[index]).map(value => ({ value, index })));
      }
      const grid = layoutCells(body, tableCells(lines[separator]).length);
      const horizontal = direction === "column";
      const cells = Array.from({ length: span }, (_, offset) =>
        grid[row - 1 + (horizontal ? 0 : offset)]?.[column - 1 + (horizontal ? offset : 0)]);
      if (cells.some(cell => !cell)) throw new Error("合并范围超出了选中的表格。");
      if (cells.some(cell => cell.spans)) throw new Error("合并范围里已有合并的单元格。");
      const values = cells.map(cell => cell.value).filter(Boolean).join("<br>");
      cells[0].value = (values || "&nbsp;") + " {" + (horizontal ? "colspan=" : "rowspan=") + span + "}";
      const removed = new Set(cells.slice(1));
      const changed = new Set(cells.map(cell => cell.index));
      for (const index of changed) {
        const remaining = body[index - separator - 1].filter(cell => !removed.has(cell));
        if (!remaining.length) throw new Error("纵向合并至少需要保留一列其他单元格。");
        lines[index] = tableRow(remaining.map(cell => cell.value));
      }
    });
  }

  function link(text, target, label) {
    const name = escapeLabel(label || text) || "链接";
    const destination = target.trim().replace(/[<>\s]/g, character => encodeURIComponent(character));
    return "[" + name + "](<" + destination + ">)";
  }

  function wikiLink(text, path, location, label) {
    const target = path.trim() + location;
    if (/[\[\]|\r\n]/.test(target)) throw new Error("Wiki 链接的目标不能包含方括号、竖线或换行。");
    const alias = (label || text).trim().replace(/[|\[\]\r\n]+/g, " ");
    return "[[" + target + (alias ? "|" + alias : "") + "]]";
  }

  function imageOption(text, source, label, option, width) {
    const selected = text.trim();
    const image = selected.match(/^!\[((?:\\.|[^\]\\])*)\]\([ \t]*(<[^<>\r\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+)(?:[ \t]+("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?(?:[ \t]+=(\d*)x(\d*))?[ \t]*\)$/);
    if (selected.startsWith("![") && !image) throw new Error("请只选中一张带有直接路径的 Markdown 图片。");
    const alt = label ? escapeLabel(label) : image?.[1] ?? (escapeLabel(selected) || "图片");
    const rawDestination = source.trim() || image?.[2] || "";
    if (!rawDestination) throw new Error("请选择 Markdown 图片，或填写图片路径。");
    const angle = rawDestination.startsWith("<") && rawDestination.endsWith(">");
    const destination = (angle ? rawDestination.slice(1, -1) : rawDestination).replace(/[<>\s]/g, character => encodeURIComponent(character));
    const hash = destination.indexOf("#");
    const base = hash === -1 ? destination : destination.slice(0, hash);
    const fragment = hash === -1 ? "" : destination.slice(hash);
    const resolved = option && !base.split(/[?&]/).includes(option)
      ? base + (base.includes("?") ? "&" : "?") + option + fragment : destination;
    const caption = image?.[3] ? " " + image[3] : "";
    const dimensions = width || image?.[4] || image?.[5]
      ? " =" + (width || image?.[4] || "") + "x" + (image?.[5] ?? "") : "";
    const target = angle || /[()]/.test(resolved) ? "<" + resolved + ">" : resolved;
    const updated = "![" + alt + "](" + target + caption + dimensions + ")";
    return image ? text.replace(selected, () => updated) : updated;
  }

  function mindMap(text) {
    const source = sampleOrSelection(text, "- 项目计划\n  - 准备\n  - 发布");
    const newline = newlineOf(source);
    const lines = linesOf(source.trim());
    const first = lines[0].match(/^([-+*]|\d+[.)])\s+(.+)$/);
    if (first && lines.slice(1).every(line => !line.trim() || /^[ \t]+/.test(line))) {
      if (!lines[0].includes("{.mindmap}")) lines[0] += "{.mindmap}";
      return block(lines.join(newline), newline);
    }
    return block(["- 主题{.mindmap}", ...lines.map(line => {
      const match = line.match(/^([ \t]*)(?:[-+*]|\d+[.)])\s+(.*)$/);
      return match ? "  " + match[1] + "- " + match[2] : line.trim() ? "  - " + line : "";
    })].join(newline), newline);
  }

  function inlineAffix(text, example, start, end = start) {
    return markdown.inlineFormat(sampleOrSelection(text, example), body => start + body + end);
  }

  function blockAttribute(text, attribute, example = "正文") {
    const body = sampleOrSelection(text, example);
    if (linesOf(body.trim()).length === 1 && !/^[ \t]*([~-]{3}|\x60{3}|:{3})/.test(body)) {
      return body.replace(/[ \t]*(?=\r\n|\r|\n|$)/, " {." + attribute + "}");
    }
    return container(body, "div {." + attribute + "}");
  }

  function headingAnchor(text, id) {
    const body = sampleOrSelection(text, "章节标题");
    if (linesOf(body.trim()).length !== 1) throw new Error("请只选中一行标题。");
    let heading = body.trim();
    if (!/^ {0,3}#{1,6}\s/.test(heading)) heading = "## " + heading;
    heading = heading.replace(/\s+#+\s*$/, "");
    const attrs = heading.match(/\s*\{([^{}\r\n]+)\}\s*$/);
    if (!attrs) return heading + " {#" + id + "}";
    const properties = attrs[1].replace(/(?:^|\s)#[\w-]+(?=\s|$)/g, "").trim();
    return heading.slice(0, attrs.index).trimEnd() + " {#" + id + (properties ? " " + properties : "") + "}";
  }

  function documentConfig(text, update) {
    const newline = newlineOf(text);
    const bom = text.startsWith("\ufeff") ? "\ufeff" : "";
    const lines = linesOf(bom ? text.slice(1) : text);
    if (!/^---[ \t]*$/.test(lines[0])) return bom + ["---", ...update([]), "---", "", ...lines].join(newline);
    const close = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/.test(line));
    if (close < 0) throw new Error("文首的 Front Matter 缺少结束的 ---。");
    const yaml = lines.slice(1, close);
    if (yaml.some(line => /^(?:\{|[?%])/.test(line))) throw new Error("Front Matter 请使用逐行的 YAML 键值写法。");
    return bom + [lines[0], ...update(yaml), ...lines.slice(close)].join(newline);
  }

  function yamlKey(lines, key) {
    const pattern = new RegExp("^(" + key + "|'" + key + "'|\"" + key + "\")[ \\t]*:(.*)$");
    const matches = lines.map((line, index) => ({ match: line.match(pattern), index })).filter(item => item.match);
    if (matches.length > 1) throw new Error("Front Matter 里有重复的 " + key + " 设置。");
    return matches[0];
  }

  function setFlag(text, key, enabled = true) {
    return documentConfig(text, lines => {
      const found = yamlKey(lines, key);
      if (!found) return [...lines, key + ": " + enabled];
      const { match, index } = found;
      const next = lines.slice(index + 1).find(line => line.trim() && !/^\s*#/.test(line));
      if (/^[ \t]+/.test(next ?? "") || !/^\s*(?:(?:true|false|null|~|yes|no|on|off|[01])\s*)?(?:#.*)?$/i.test(match[2])) {
        throw new Error("请先把 Front Matter 的 " + key + " 改成简单的是／否值。");
      }
      const comment = match[2].match(/\s*#.*$/)?.[0].trimStart();
      lines[index] = match[1] + ": " + enabled + (comment ? " " + comment : "");
      return lines;
    });
  }

  function yamlTagValue(value) {
    const text = value.trim();
    if (!text) return "";
    if (text.startsWith("'")) {
      const single = text.match(/^'((?:[^']|'')*)'\s*(?:#.*)?$/);
      if (single) return single[1].replace(/''/g, "'");
    } else if (text.startsWith('"')) {
      const double = text.match(/^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/);
      if (double) {
        try { return JSON.parse('"' + double[1] + '"'); }
        catch { /* Leave YAML-specific escapes alone. */ }
      }
    } else if (!/^[\[{|>&*!]/.test(text)) {
      return text.replace(/\s+#.*$/, "").trim();
    }
    throw new Error("现有标签含 YAML 引用或复杂值，请先改成普通字符串标签。");
  }

  function yamlFlowTags(value) {
    const tags = [];
    let quoted = "";
    let start = value.indexOf("[") + 1;
    for (let index = start; index < value.length; index++) {
      const char = value[index];
      if (quoted) {
        if (quoted === '"' && char === "\\") index++;
        else if (char === quoted && value[index + 1] === "'" && quoted === "'") index++;
        else if (char === quoted) quoted = "";
      } else if (char === '"' || char === "'") {
        if (!value.slice(start, index).trim()) quoted = char;
      } else if (char === "," || char === "]") {
        const tag = yamlTagValue(value.slice(start, index));
        if (tag) tags.push(tag);
        start = index + 1;
        if (char === "]" && /^\s*(?:#.*)?$/.test(value.slice(start))) return { tags, index };
      }
    }
    throw new Error("请把现有标签写成单行数组或逐行列表。");
  }

  function addTags(text, input) {
    const tags = [...new Set(input.split(/[,，\r\n]+/).map(tag => tag.trim().replace(/^#/, "")).filter(Boolean))];
    if (!tags.length) throw new Error("请输入至少一个标签。");
    return documentConfig(text, lines => {
      const found = yamlKey(lines, "tags");
      if (!found) return [...lines, "tags: [" + tags.map(tag => JSON.stringify(tag)).join(", ") + "]"];
      const { match, index } = found;
      const value = match[2];
      if (/^\s*\[/.test(value)) {
        const flow = yamlFlowTags(value);
        const additions = tags.filter(tag => !flow.tags.includes(tag)).map(tag => JSON.stringify(tag));
        if (!additions.length) return lines;
        const prior = value.slice(0, flow.index).trimEnd();
        const join = prior.endsWith("[") ? "" : prior.endsWith(",") ? " " : ", ";
        lines[index] = match[1] + ":" + prior + join + additions.join(", ") + value.slice(flow.index);
      } else if (/^\s*(?:#.*)?$/.test(value)) {
        const existing = [];
        let end = index + 1;
        let indent = "  ";
        for (let cursor = end; cursor < lines.length; cursor++) {
          const row = lines[cursor].match(/^([ \t]*)-[ \t]+(.+)$/);
          if (row) {
            indent = row[1];
            existing.push(yamlTagValue(row[2]));
            end = cursor + 1;
          } else if (lines[cursor].trim() && !/^\s*#/.test(lines[cursor])) {
            if (/^[ \t]+/.test(lines[cursor])) throw new Error("现有 tags 列表含有复杂 YAML。");
            break;
          }
        }
        const additions = tags.filter(tag => !existing.includes(tag));
        lines.splice(end, 0, ...additions.map(tag => indent + "- " + JSON.stringify(tag)));
      } else {
        throw new Error("现有 tags 请使用 YAML 数组或列表。");
      }
      return lines;
    });
  }

  function replaceRange(text, range, replacement) {
    return text.slice(0, range.start) + replacement + text.slice(range.end);
  }

  function assertBodyRange(text, range) {
    const frontMatter = text.match(/^\ufeff?---[ \t]*(?:\r\n|\r|\n)[\s\S]*?^---[ \t]*(?=\r\n|\r|\n|$)/m);
    if (frontMatter?.index === 0 && range.start <= frontMatter[0].length) {
      throw new Error("请把光标或选区移到 Front Matter 下方的正文。");
    }
  }

  function addDefinition(text, range, key, value, footnote) {
    assertBodyRange(text, range);
    const prefix = footnote ? "^" : "";
    const newline = newlineOf(text);
    const chosen = text.slice(range.start, range.end);
    const body = chosen.trimEnd();
    const name = key.trim() || (footnote ? "注" : "链接");
    const definition = value.trim().replace(/\r\n|\r|\n/g, newline + "    ");
    let id = name;
    let add = true;
    for (let number = 2; ; number++) {
      const used = new RegExp("^ {0,3}\\[" + escapePattern(prefix + id) + "\\]:[ \\t]*(.*)$", "im").exec(text);
      if (!used) break;
      if (used[1].trim() === definition && !footnote) {
        add = false;
        break;
      }
      id = name + "-" + number;
    }
    const reference = "[" + prefix + id + "]";
    const anchor = footnote ? body + reference : "[" + escapeLabel(body || name) + "]" + reference;
    const next = replaceRange(text, range, anchor + chosen.slice(body.length));
    const spacing = next.endsWith(newline.repeat(2)) ? "" : next.endsWith(newline) ? newline : newline.repeat(2);
    return add ? next + spacing + reference + ": " + definition + newline : next;
  }

  function addMacro(text, range, expression) {
    assertBodyRange(text, range);
    return setFlag(replaceRange(text, range, expression), "enableMacro");
  }

  function diagram(text, language, sample, header = "") {
    const body = sampleOrSelection(text, sample);
    return block(codeBlock(header ? header + newlineOf(body) + body : body, language).trim());
  }

  Object.assign(markdown, {
    newlineOf, linesOf, block, alert, pairedContainer, tableFromTsv, multiLineTable, tableAlign, tableCaption,
    mergeTableCells, link, wikiLink, imageOption, mindMap, inlineAffix, blockAttribute, headingAnchor, setFlag,
    addTags, addDefinition, addMacro, diagram,
  });
})();
