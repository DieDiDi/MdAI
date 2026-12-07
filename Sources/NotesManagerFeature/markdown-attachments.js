// Shared by the native and Electron importers. Only edit destinations in the original source,
// so labels, titles, whitespace, line endings and the rest of the document survive the import.
function rewriteMarkdownAttachments(markdown, relocate) {
  function rewrite(raw) {
    const cut = raw.search(/[?#]/);
    const suffix = cut < 0 ? '' : raw.slice(cut);
    let file = cut < 0 ? raw : raw.slice(0, cut);
    if (/^file:\/\/(?:localhost)?\//i.test(file)) {
      file = file.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/(?=[a-z]:\/)/i, '');
    } else if (/^[a-z][\w+.-]*:/i.test(file) && !/^[a-z]:[/\\]/i.test(file)) {
      return raw;
    }
    try { file = decodeURIComponent(file); } catch { return raw; }
    if (!file || /^[/\\]{2}/.test(file) || /[\x00-\x1f]/.test(file)) return raw;
    file = file.replace(/\\([()<> ])/g, '$1').replace(/\\/g, '/');
    const copy = relocate(file);
    if (!copy || (!raw.includes('\\') && (copy === file || './' + copy === file))) return raw;
    return copy.split('/').map(part => encodeURIComponent(part)
      .replace(/[()']/g, ch => '%' + ch.charCodeAt(0).toString(16))).join('/') + suffix;
  }

  // Skip literal Markdown before looking for destinations. Fences and code spans close
  // only on matching delimiter runs. Link destinations can contain balanced parentheses.
  const tokens = new RegExp([
    /^ {0,3}(`{3,}|~{3,})[^\r\n]*/.source,          // fenced code
    /^(?: {4}|\t)[^\r\n]*/.source,                  // indented code
    /<!--|\\[!\[\]`\\]|(`+)/.source,                  // comments, escapes, code spans
    /!\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]/.source,     // wiki embeds
    /<(?:img|a|audio|video|source)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/.source,
    /(^ {0,3}\[(?:\\.|[^\]\\\r\n])+\]:[ \t]*(?:\r?\n[ \t]*)?)/.source,
    /\[|\]/.source,
  ].join('|'), 'gim');
  const edits = [];
  let brackets = 0;
  function edit(start, raw) {
    const value = rewrite(raw);
    if (value !== raw) edits.push({ start, end: start + raw.length, value });
  }
  let match;
  while ((match = tokens.exec(markdown))) {
    const [token, fence, ticks, wiki, definition] = match;
    if (fence) {
      const close = new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}[ \\t]*\\r?$', 'gm');
      close.lastIndex = tokens.lastIndex;
      tokens.lastIndex = close.exec(markdown) ? close.lastIndex : markdown.length;
      brackets = 0;
    } else if (ticks) {
      const close = new RegExp('(?<!`)' + ticks + '(?!`)', 'g');
      close.lastIndex = tokens.lastIndex;
      if (close.exec(markdown)) tokens.lastIndex = close.lastIndex;
    } else if (token === '<!--') {
      const end = markdown.indexOf('-->', tokens.lastIndex);
      tokens.lastIndex = end < 0 ? markdown.length : end + 3;
    } else if (wiki) {
      edit(match.index + 3, wiki);
    } else if (token.startsWith('<')) {
      const attr = /\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
      for (const item of token.matchAll(attr)) {
        if (!/^(?:href|src|poster)$/i.test(item[1])) continue;
        const raw = item[2] ?? item[3] ?? item[4];
        edit(match.index + item.index + item[0].length - raw.length - Number(item[4] === undefined), raw);
      }
    } else if (token === '[') {
      brackets++;
    } else {
      let start = tokens.lastIndex;
      if (!definition) {
        if (token !== ']' || !brackets) continue;
        brackets--;
        if (markdown[start] !== '(') continue;
        start++;
        while (/[ \t\r\n]/.test(markdown.charAt(start)) && start < markdown.length) start++;
      }
      const angle = markdown[start] === '<';
      if (angle) start++;
      let end = start;
      let depth = 0;
      while (end < markdown.length) {
        const c = markdown[end];
        if (c === '\\' && /[()<> ]/.test(markdown.charAt(end + 1))) { end += 2; continue; }
        if (c === '\r' || c === '\n') break;
        if (angle ? c === '>' : /\s/.test(c)) break;
        if (!angle && c === '(') depth++;
        if (!angle && c === ')') {
          if (!depth) break;
          depth--;
        }
        end++;
      }
      if (start === end || (angle && markdown[end] !== '>')) continue;
      const tail = end + Number(angle);
      if (!definition) {
        const closing = /\s*(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))\s*)?\)/y;
        closing.lastIndex = tail;
        if (!closing.exec(markdown)) continue;
        tokens.lastIndex = closing.lastIndex;
      } else {
        tokens.lastIndex = tail;
      }
      edit(start, markdown.slice(start, end));
    }
  }
  let from = 0;
  const parts = [];
  for (const { start, end, value } of edits) {
    parts.push(markdown.slice(from, start), value);
    from = end;
  }
  return parts.join('') + markdown.slice(from);
}

if (typeof module !== 'undefined') module.exports = { rewriteMarkdownAttachments };
