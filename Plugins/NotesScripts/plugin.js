(() => {
  const get = id => document.getElementById(id);
  const form = get("create-note");
  const title = get("note-title");
  const toggleCreateButton = get("toggle-create");
  const createButton = get("create-button");
  const directoryButton = get("choose-directory");
  const category = get("script-category");
  const search = get("script-search");
  const favoriteFilter = get("show-favorites");
  const results = get("script-results");
  const emptyState = get("empty-state");
  const appearance = get("appearance");
  const setup = get("command-setup");
  const setupFields = get("setup-fields");
  const setupApply = get("setup-apply");
  const intro = document.querySelector(".script-intro");
  const scriptName = get("script-name");
  const scriptDescription = get("script-description");
  const status = get("status");
  const commandMenu = get("command-menu");
  const menuRun = get("command-menu-run");
  const menuFavorite = get("command-menu-favorite");
  const formatting = window.notesScriptFormatting;

  const categories = new Map([
    ["text", "文字格式"], ["layout", "段落与布局"], ["table", "表格"], ["code", "代码"],
    ["links", "链接与注释"], ["media", "图片与附件"], ["diagram", "图表与公式"],
    ["document", "文档设置"], ["print", "打印与导出"], ["custom", "自定义"],
  ]);
  const existing = {
    "code-group": { rank: 6, category: "code", keywords: "code-group 选项卡 标签页 多块" },
    "fold-heading": { rank: 7, keywords: "details 收起 展开" },
    "fold-block": { keywords: "HTML details summary 收起 展开" },
    task: { rank: 8, keywords: "待办 TODO checkbox 勾选 复选框" },
    "code-block": { category: "code", keywords: "围栏代码 fenced code 可复制" },
  };
  const defaults = ["alert", "tsv-table", "text-tabs", "columns", "toc", "code-group", "fold-heading", "task"];
  const commands = [
    ...(window.notesScriptCommands ?? []).map(command => ({
      ...command, category: command.group === "text" ? "text" : "layout", ...existing[command.id],
    })),
    ...(window.notesScriptCatalog ?? []),
  ];
  const actions = [toggleCreateButton, createButton, directoryButton, setupApply];
  const commandButtons = new Map();
  const normalize = value => String(value ?? "").normalize("NFKC").toLowerCase();
  let directory = null;
  let busy = false;
  let favoritesOnly = false;
  let favorites = new Set(defaults);
  let favoritesReady = false;
  let saveQueue = Promise.resolve();
  let pendingCommand;
  let describedEntry;
  let menuCommand;

  function addCustomCommands(custom) {
    if (!Array.isArray(custom)) return "自定义脚本未加载，请检查 scripts/custom-commands.js。";
    const ids = new Set(commands.map(command => command.id));
    const invalid = [];
    for (const [index, command] of custom.entries()) {
      const valid = ["id", "label", "mark", "description"].every(
        field => typeof command?.[field] === "string" && command[field].trim(),
      ) && typeof command.transform === "function" && [undefined, "text", "block"].includes(command.group) &&
        (command.category === undefined || categories.has(command.category));
      if (!valid || ids.has(command.id)) {
        invalid.push(index + 1);
        continue;
      }
      ids.add(command.id);
      commands.push({ ...command, category: command.category ?? (command.group === "text" ? "text" : "custom") });
    }
    return invalid.length ? "自定义脚本第 " + invalid.join("、") + " 项配置无效或 ID 重复。" : "";
  }

  const customError = addCustomCommands(window.notesScriptCustomCommands);
  commands.sort((a, b) => (a.rank ?? 1000) - (b.rank ?? 1000));

  async function callHost(method, params = {}) {
    const bridge = window.webkit?.messageHandlers?.notesPlugin;
    if (!bridge) throw new Error("请从 MdAI 打开此插件。");
    return bridge.postMessage({ method, params });
  }

  function showStatus(message = "", tone = "") {
    status.textContent = message;
    status.dataset.tone = tone;
    status.hidden = !message;
  }

  function showDescription(entry) {
    if (describedEntry === entry) return;
    describedEntry = entry;
    scriptName.textContent = entry.label;
    scriptDescription.textContent = entry.description;
    intro.scrollTop = 0;
  }

  function describe(control, entry) {
    control.addEventListener("pointerenter", event => {
      if (event.pointerType === "mouse") showDescription(entry);
    });
    control.addEventListener("focus", () => showDescription(entry));
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    for (const control of actions) control.disabled = true;
    showStatus();
    try {
      await action();
    } catch (error) {
      showStatus(error?.message || String(error), "error");
    } finally {
      busy = false;
      for (const control of actions) control.disabled = false;
    }
  }

  function setDirectory(path) {
    directory = path;
    directoryButton.title = path ? "更改工作目录：" + path : "选择工作目录";
    directoryButton.setAttribute("aria-label", directoryButton.title);
  }

  function setCreateForm(open) {
    form.hidden = !open;
    toggleCreateButton.setAttribute("aria-expanded", String(open));
    if (open) title.focus();
  }

  async function chooseDirectory() {
    setDirectory((await callHost("chooseDirectory")).directory);
  }

  describe(toggleCreateButton, { label: "新建 Markdown", description: "输入文件名后，在工作目录新建笔记。" });
  describe(directoryButton, { label: "选择工作目录", description: "选择新建笔记的位置。悬停可查看当前目录。" });
  toggleCreateButton.addEventListener("click", () => {
    if (form.hidden) closeSetup();
    showStatus();
    setCreateForm(form.hidden);
  });
  directoryButton.addEventListener("click", () => void run(chooseDirectory));
  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || busy) return;
    event.preventDefault();
    setCreateForm(false);
    toggleCreateButton.focus();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const name = title.value.trim();
    if (!name) {
      title.focus();
      showStatus("请输入文档名称。", "error");
      return;
    }
    void run(async () => {
      if (!directory) await chooseDirectory();
      if (!directory) return;
      const note = await callHost("createNote", { title: name });
      if (title.value.trim() === name) title.value = "";
      setCreateForm(false);
      showStatus(note.warning || "已新建 " + note.name, note.warning ? "" : "success");
    });
  });

  async function capture(command) {
    if (command.scope !== "document") return callHost("getSelection");
    const excerpt = command.usesSelection ? await callHost("getSelection") : null;
    const note = await callHost("getSelection", { scope: "document" });
    if (!excerpt) return note;
    // A document edit can include a source-range edit and a separate front matter or definition edit.
    // Compare both captures before reusing offsets so a tab switch or keystroke can't edit the wrong text.
    const selected = excerpt.selectionRevision?.match(/^(.*):source:(\d+):(\d+)$/);
    const whole = note.selectionRevision?.match(/^(.*):document:0:(\d+)$/);
    const start = Number(selected?.[2]);
    const end = Number(selected?.[3]);
    if (!selected || !whole || excerpt.documentID !== note.documentID || selected[1] !== whole[1] ||
        start > end || end > note.text.length || note.text.slice(start, end) !== excerpt.text) {
      throw new Error("笔记或选区已变化，请重新选择内容。");
    }
    return { ...note, range: { start, end } };
  }

  async function apply(command, selection, values) {
    const text = values
      ? command.transform(selection.text, values, selection.range) : command.transform(selection.text);
    if (typeof text !== "string") throw new Error("脚本必须返回 Markdown 文本。");
    if (text === selection.text) {
      showStatus("选区内容未发生变化。");
      return;
    }
    try {
      await callHost("replaceSelection", { token: selection.token, text });
    } catch (error) {
      if (pendingCommand?.selection === selection) closeSetup();
      throw error;
    }
    showStatus("已应用「" + command.label + "」", "success");
  }

  function closeSetup(restoreFocus = false) {
    const command = pendingCommand?.command;
    pendingCommand = undefined;
    setup.hidden = true;
    setupFields.replaceChildren();
    if (restoreFocus && command) {
      const button = commandButtons.get(command.id);
      if (button?.isConnected && !button.disabled) button.focus();
      else search.focus();
    }
  }

  function makeField(field) {
    const label = document.createElement("label");
    const name = document.createElement("span");
    name.textContent = field.label;
    const input = document.createElement(field.choices ? "select" : field.type === "textarea" ? "textarea" : "input");
    if (input.tagName === "INPUT") input.type = field.type ?? "text";
    for (const option of field.choices ?? []) input.add(new Option(option.label, option.value));
    for (const attribute of ["placeholder", "pattern", "min", "max"]) {
      if (field[attribute] !== undefined) input.setAttribute(attribute, field[attribute]);
    }
    if (input.tagName === "TEXTAREA") input.rows = 3;
    input.name = field.name;
    input.required = field.required ?? false;
    input.value = field.value ?? "";
    label.append(name, input);
    return { label, input };
  }

  function invoke(command) {
    if (busy) return;
    closeSetup();
    setCreateForm(false);
    void run(async () => {
      const selection = await capture(command);
      if (!command.fields?.length) {
        await apply(command, selection);
        return;
      }
      get("setup-label").textContent = command.label;
      get("setup-description").textContent = command.description;
      const fields = command.fields.map(makeField);
      setupFields.replaceChildren(...fields.map(field => field.label));
      pendingCommand = { command, selection, fields };
      setup.hidden = false;
      fields[0].input.focus();
    });
  }

  get("setup-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!pendingCommand) return;
    const { command, selection, fields } = pendingCommand;
    const values = {};
    for (const { input } of fields) {
      if (input.required && !input.value.trim()) {
        input.focus();
        showStatus("请填写此项。", "error");
        return;
      }
      values[input.name] = input.type === "number" ? input.valueAsNumber : input.value;
    }
    void run(async () => {
      await apply(command, selection, values);
      closeSetup();
    });
  });
  get("setup-cancel").addEventListener("click", () => closeSetup(true));
  setup.addEventListener("keydown", event => {
    if (event.key !== "Escape" || busy) return;
    event.preventDefault();
    closeSetup(true);
  });

  function score(command, terms) {
    const name = normalize(command.label);
    const aliases = normalize([command.id, command.keywords, categories.get(command.category)].join(" "));
    const description = normalize(command.description);
    let points = 0;
    for (const term of terms) {
      if (name === term) points += 12;
      else if (name.startsWith(term)) points += 8;
      else if (name.includes(term)) points += 6;
      else if (aliases.includes(term)) points += 4;
      else if (description.includes(term)) points += 1;
      else return -1;
    }
    return points;
  }

  async function changeFavorite(command) {
    if (!favoritesReady) return;
    const saved = !favorites.has(command.id);
    if (!saved) favorites.delete(command.id);
    else favorites.add(command.id);
    render();
    focusCommand(command);
    showStatus((saved ? "已收藏「" : "已取消收藏「") + command.label + "」", "success");
    const state = [...favorites];
    const save = saveQueue.then(async () => {
      if (window.location.protocol === "file:") {
        window.localStorage.setItem("notes-script-favorites", JSON.stringify(state));
      } else {
        const response = await fetch("/api/favorites", {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(state),
        });
        if (!response.ok) throw new Error("收藏保存失败。");
      }
    });
    saveQueue = save.catch(() => {});
    try { await save; }
    catch { showStatus("收藏已更新，但未能保存到本机。", "error"); }
  }

  function focusCommand(command) {
    const button = commandButtons.get(command.id);
    (button?.isConnected ? button : search).focus({ preventScroll: true });
  }

  function closeCommandMenu(restoreFocus = false) {
    if (!menuCommand) return;
    const command = menuCommand;
    menuCommand = undefined;
    commandMenu.hidden = true;
    commandButtons.get(command.id).setAttribute("aria-expanded", "false");
    if (restoreFocus) focusCommand(command);
  }

  function openCommandMenu(command, x, y) {
    if (busy) return;
    closeCommandMenu();
    menuCommand = command;
    commandButtons.get(command.id).setAttribute("aria-expanded", "true");
    get("command-menu-title").textContent = command.label;
    menuRun.textContent = command.fields?.length ? "设置并应用" : "应用脚本";
    menuFavorite.textContent = favorites.has(command.id) ? "取消收藏" : "收藏脚本";
    menuFavorite.disabled = !favoritesReady;
    showDescription(command);
    commandMenu.hidden = false;
    const edge = 6;
    const { clientWidth, clientHeight } = document.documentElement;
    commandMenu.style.left = Math.max(edge, Math.min(x, clientWidth - commandMenu.offsetWidth - edge)) + "px";
    commandMenu.style.top = Math.max(edge, Math.min(y, clientHeight - commandMenu.offsetHeight - edge)) + "px";
    menuRun.focus({ preventScroll: true });
  }

  function addCommandButton(command) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "command-button";
    button.title = command.label;
    button.setAttribute("aria-label", command.label);
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    const mark = document.createElement("span");
    mark.className = "command-symbol";
    mark.setAttribute("aria-hidden", "true");
    if (command.icon) {
      const icon = document.createElement("span");
      icon.className = command.icon;
      mark.append(icon);
    } else {
      mark.textContent = command.mark;
    }
    button.append(mark);
    actions.push(button);
    describe(button, command);
    button.addEventListener("click", () => {
      closeCommandMenu();
      invoke(command);
    });
    button.addEventListener("contextmenu", event => {
      event.preventDefault();
      openCommandMenu(command, event.clientX, event.clientY);
    });
    button.addEventListener("keydown", event => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      const anchor = button.getBoundingClientRect();
      openCommandMenu(command, anchor.left, anchor.bottom);
    });
    commandButtons.set(command.id, button);
  }

  function group(name, entries) {
    const section = document.createElement("section");
    section.className = "result-group";
    section.setAttribute("aria-label", name);
    const heading = document.createElement("h2");
    heading.textContent = name;
    const grid = document.createElement("div");
    grid.className = "command-grid";
    for (const command of entries) {
      grid.append(commandButtons.get(command.id));
    }
    section.append(heading, grid);
    return section;
  }

  function render() {
    closeCommandMenu();
    const terms = normalize(search.value).trim().split(/\s+/).filter(Boolean);
    const selected = category.value;
    const matched = commands.filter(command => (!selected || command.category === selected) &&
      (!favoritesOnly || favorites.has(command.id)));
    const sections = [];
    if (terms.length) {
      const found = matched.map(command => ({ command, score: score(command, terms) }))
        .filter(result => result.score >= 0).sort((a, b) => b.score - a.score).map(result => result.command);
      if (found.length) sections.push(group("搜索结果", found));
    } else if (favoritesOnly) {
      if (matched.length) sections.push(group("已收藏", matched));
    } else {
      const pinned = selected ? [] : matched.filter(command => favorites.has(command.id));
      if (pinned.length) sections.push(group("已收藏", pinned));
      for (const [key, name] of categories) {
        const members = matched.filter(command => command.category === key && (selected || !favorites.has(command.id)));
        if (members.length) sections.push(group(name, members));
      }
    }
    const styleHelp = "文字 字号 大小 字体 颜色 色板 高亮 字色 color font size highlight";
    appearance.hidden = !formatting || favoritesOnly || Boolean(selected && selected !== "text") ||
      (terms.length > 0 && !terms.every(term => styleHelp.includes(term)));
    if (terms.length && !appearance.hidden) appearance.open = true;
    results.replaceChildren(...sections);
    emptyState.hidden = sections.length > 0 || (!appearance.hidden && terms.length > 0);
    emptyState.textContent = terms.length ? "没有匹配的脚本。可以换个关键词或分类。" :
      favoritesOnly ? "在脚本图标上点右键即可收藏。" : "这个分类暂时没有脚本。";
  }

  async function loadFavorites() {
    try {
      let saved;
      if (window.location.protocol === "file:") {
        saved = JSON.parse(window.localStorage.getItem("notes-script-favorites") ?? "null");
      } else {
        const response = await fetch("/api/favorites");
        if (!response.ok) throw new Error("收藏读取失败。");
        saved = (await response.json()).favorites;
      }
      if (Array.isArray(saved)) favorites = new Set(saved);
    } catch {
      showStatus("无法读取本机收藏，已显示默认收藏。", "error");
    } finally {
      favoritesReady = true;
      render();
    }
  }

  function swatches(id, colors, name, transform) {
    for (const { label, value } of colors) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "swatch";
      const command = { label: name + " · " + label, description: "为选区应用" + label + name + "。",
        transform: text => transform(text, value) };
      button.title = command.label;
      button.setAttribute("aria-label", command.label);
      button.style.setProperty("--swatch", value);
      actions.push(button);
      describe(button, command);
      button.addEventListener("click", () => invoke(command));
      get(id).append(button);
    }
  }

  if (formatting) {
    swatches("text-colors", formatting.colors, "文字颜色", formatting.setColor);
    swatches("highlight-colors", formatting.highlightColors, "高亮", formatting.setHighlight);
    const slider = get("font-size-input");
    const sizeText = get("font-size-value");
    const applySize = get("apply-font-size");
    slider.min = formatting.fontSize.min;
    slider.max = formatting.fontSize.max;
    slider.value = formatting.fontSize.initial;
    actions.push(slider, applySize);

    function updateSizeText() {
      sizeText.textContent = slider.value + " px";
      slider.setAttribute("aria-valuetext", sizeText.textContent);
      applySize.setAttribute("aria-label", "应用字号 " + sizeText.textContent);
    }

    function applyFontSize() {
      const size = slider.valueAsNumber;
      invoke({ label: "字号 " + size + " px", transform: text => formatting.setSize(text, size) });
    }

    updateSizeText();
    slider.disabled = false;
    applySize.disabled = false;
    describe(slider, { label: "字号", description: "拖动滑杆，松手后应用。点当前数值可再次应用。" });
    slider.addEventListener("input", updateSizeText);
    slider.addEventListener("change", applyFontSize);
    applySize.addEventListener("click", applyFontSize);
  }

  category.add(new Option("全部分类", ""));
  for (const [key, name] of categories) {
    if (commands.some(command => command.category === key) || (key === "text" && formatting)) {
      category.add(new Option(name, key));
    }
  }
  for (const command of commands) addCommandButton(command);
  menuRun.addEventListener("click", () => {
    if (!menuCommand) return;
    const command = menuCommand;
    closeCommandMenu(true);
    invoke(command);
  });
  menuFavorite.addEventListener("click", () => {
    if (menuCommand) void changeFavorite(menuCommand);
  });
  commandMenu.addEventListener("keydown", event => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeCommandMenu(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const last = menuFavorite.disabled ? menuRun : menuFavorite;
      const next = event.key === "Home" || (event.key !== "End" && document.activeElement === last)
        ? menuRun : last;
      next.focus({ preventScroll: true });
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!commandMenu.contains(event.target)) closeCommandMenu();
  });
  document.addEventListener("focusin", event => {
    if (!commandMenu.contains(event.target)) closeCommandMenu();
  });
  get("catalog").addEventListener("scroll", () => closeCommandMenu());
  window.addEventListener("resize", () => closeCommandMenu());
  search.addEventListener("input", render);
  category.addEventListener("change", render);
  favoriteFilter.addEventListener("click", () => {
    favoritesOnly = !favoritesOnly;
    favoriteFilter.setAttribute("aria-pressed", String(favoritesOnly));
    favoriteFilter.firstElementChild.textContent = favoritesOnly ? "★" : "☆";
    render();
  });
  search.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape" && search.value) {
      event.preventDefault();
      search.value = "";
      render();
    } else if (event.key === "ArrowDown" || event.key === "Enter") {
      const first = results.querySelector(".command-button");
      if (!first) return;
      event.preventDefault();
      first.focus();
    }
  });
  render();
  void loadFavorites();
  void callHost("getSettings").then(settings => {
    setDirectory(settings.directory);
    if (!window.notesScriptCatalog?.length || !window.notesScriptCommands?.length) {
      showStatus("内置脚本未加载，请检查插件文件。", "error");
    } else if (customError) {
      showStatus(customError, "error");
    }
  }).catch(error => showStatus(error.message, "error"));
})();
