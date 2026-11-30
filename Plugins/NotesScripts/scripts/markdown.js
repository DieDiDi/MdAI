(() => {
  const listMarker = /^(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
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

  function container(body, info, newline = body.match(/\r\n|\r|\n/)?.[0] ?? "\n") {
    let length = 3;
    for (const [, marker] of body.matchAll(/^[ \t]*(:{3,})[ \t]*$/gm)) {
      length = Math.max(length, marker.length + 1);
    }
    const fence = ":".repeat(length);
    const closingBreak = /[\r\n]$/.test(body) ? "" : newline;
    return `${newline}${newline}${fence} ${info}${newline}${body}${closingBreak}${fence}${newline}${newline}`;
  }

  function fold(text) {
    return container(text.trim() ? text : "在这里输入内容", "details 折叠");
  }

  function foldBlock(text) {
    const body = text.trim() ? text : "在这里输入内容";
    const newline = text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    const blankLine = newline + newline;
    const closingBreak = /[\r\n]$/.test(body) ? newline : blankLine;
    return `${blankLine}<details>${newline}<summary>折叠</summary>${blankLine}` +
      `${body}${closingBreak}</details>${blankLine}`;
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

  function codeBlock(text, info = "") {
    const body = text || "在这里输入代码";
    const newline = body.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    const fence = backtickFence(body, 3);
    const closingBreak = /[\r\n]$/.test(body) ? "" : newline;
    return newline + fence + info + newline + body + closingBreak + fence + newline;
  }

  function codeGroup(text, title = "标签") {
    const newline = text.match(/\r\n|\r|\n/)?.[0] ?? "\n";
    const blocks = fencedBlocks(text);
    if (blocks.length) {
      const labelled = blocks.map(([opening, ...lines], index) => {
        const label = blocks.length === 1 ? title : `${title} ${index + 1}`;
        const fence = /\[[^\]]+\]/.test(opening) ? opening : `${opening.trimEnd()} [${label}]`;
        return [fence, ...lines].join(newline);
      });
      return container(labelled.join(newline + newline), "code-group");
    }
    const block = codeBlock(text || "\n", `text [${title}]`).trimStart();
    return container(block, "code-group");
  }

  function fencedBlocks(text) {
    const blocks = [];
    let block;
    let delimiter;
    for (const line of text.split(/\r\n|\r|\n/)) {
      const opening = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (block) {
        block.push(line);
        if (opening && opening[1].startsWith(delimiter) && !opening[2].trim()) {
          blocks.push(block);
          block = undefined;
        }
      } else if (line.trim()) {
        if (!opening || (opening[1][0] === "`" && opening[2].includes("`"))) return [];
        delimiter = opening[1];
        block = [line];
      }
    }
    return block ? [] : blocks;
  }

  function quote(text) {
    const lines = (text || "引用内容").split(/(\r\n|\r|\n)/);
    return lines.map((line, index) => {
      if (index % 2 === 1 || (!line && index === lines.length - 1)) return line;
      return line ? `> ${line}` : ">";
    }).join("");
  }

  window.notesScriptMarkdown = {
    inlineFormat, clearInlineFormat, spanStyle, list, heading, container, fold, foldBlock, code, codeBlock, codeGroup, quote,
  };
})();
