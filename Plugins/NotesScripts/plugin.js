(() => {
  const form = document.querySelector("#create-note");
  const title = document.querySelector("#note-title");
  const toggleCreateButton = document.querySelector("#toggle-create");
  const createButton = document.querySelector("#create-button");
  const directoryButton = document.querySelector("#choose-directory");
  const textCommands = document.querySelector("#text-commands");
  const blockCommands = document.querySelector("#block-commands");
  const status = document.querySelector("#status");
  const commands = window.notesScriptCommands ?? [];
  const formatting = window.notesScriptFormatting;
  const inlineCommands = new Set(["bold", "italic", "underline", "strike", "code"]);
  const actionControls = [toggleCreateButton, createButton, directoryButton];
  let directory = null;
  let busy = false;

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

  function setDirectory(path) {
    directory = path;
    directoryButton.title = path ? `更改工作目录：${path}` : "选择工作目录";
    directoryButton.setAttribute("aria-label", directoryButton.title);
  }

  function setCreateForm(open) {
    form.hidden = !open;
    toggleCreateButton.setAttribute("aria-expanded", String(open));
    if (open) title.focus();
  }

  async function chooseDirectory() {
    const settings = await callHost("chooseDirectory");
    setDirectory(settings.directory);
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    for (const control of actionControls) control.disabled = true;
    showStatus();
    try {
      await action();
    } catch (error) {
      showStatus(error?.message || String(error), "error");
    } finally {
      busy = false;
      for (const control of actionControls) control.disabled = false;
    }
  }

  toggleCreateButton.addEventListener("click", () => {
    showStatus();
    setCreateForm(form.hidden);
  });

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
      showStatus(note.warning || `已新建 ${note.name}`, note.warning ? "" : "success");
    });
  });

  directoryButton.addEventListener("click", () => void run(chooseDirectory));

  function applyFormat(label, transform) {
    return run(async () => {
      const selection = await callHost("getSelection");
      const text = transform(selection.text);
      if (text === selection.text) {
        showStatus("选区内容未发生变化。");
        return;
      }
      await callHost("replaceSelection", { token: selection.token, text });
      showStatus(`已应用「${label}」`, "success");
    });
  }

  function formatButton(label, className, transform) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.title = label;
    button.setAttribute("aria-label", label);
    actionControls.push(button);
    button.addEventListener("click", () => void applyFormat(label, transform));
    return button;
  }

  for (const command of commands) {
    const button = formatButton(command.label, "icon-button script-button", text => command.transform(text));
    const mark = document.createElement("span");
    mark.className = "command-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = command.mark;
    button.append(mark);
    const group = command.group ?? (inlineCommands.has(command.id) ? "text" : "block");
    (group === "text" ? textCommands : blockCommands).append(button);
  }

  function addSwatches(container, colors, label, transform) {
    for (const { label: name, value } of colors) {
      const swatch = formatButton(`${label} · ${name}`, "swatch", text => transform(text, value));
      swatch.style.setProperty("--swatch", value);
      container.append(swatch);
    }
  }

  if (formatting) {
    addSwatches(document.querySelector("#text-colors"), formatting.colors, "文字", formatting.setColor);
    addSwatches(document.querySelector("#highlight-colors"), formatting.highlightColors, "高亮", formatting.setHighlight);

    const slider = document.querySelector("#font-size-input");
    const sizeText = document.querySelector("#font-size-value");
    const applySize = document.querySelector("#apply-font-size");
    slider.min = formatting.fontSize.min;
    slider.max = formatting.fontSize.max;
    slider.value = formatting.fontSize.initial;
    actionControls.push(slider, applySize);

    function updateSizeText() {
      sizeText.textContent = `${slider.value} px`;
      slider.setAttribute("aria-valuetext", sizeText.textContent);
      applySize.setAttribute("aria-label", `应用字号 ${sizeText.textContent}`);
    }

    function applyFontSize() {
      const size = slider.valueAsNumber;
      updateSizeText();
      void applyFormat(`字号 ${size} px`, text => formatting.setSize(text, size));
    }

    updateSizeText();
    slider.addEventListener("input", updateSizeText);
    slider.addEventListener("change", applyFontSize);
    applySize.addEventListener("click", applyFontSize);
  }

  void run(async () => {
    const settings = await callHost("getSettings");
    setDirectory(settings.directory);
    if (!commands.length) showStatus("格式脚本未加载，请检查 commands.js。", "error");
  });
})();
