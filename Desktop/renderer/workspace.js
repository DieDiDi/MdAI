const $ = id => document.getElementById(id);
const sidebar = $('sidebar');
const filter = $('filter');
const categoryDialog = $('category-dialog');
const moveDialog = $('move-dialog');
const confirmDialog = $('confirm-dialog');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const pluginButtons = [...document.querySelectorAll('[data-plugin-id]')];
let state = { categories: [], notes: [], tabs: [], activeId: null };
let selectedCategory = null;
let busy = false;
let statusTimer;
const collapsed = new Set();

function report(message, error = false) {
  clearTimeout(statusTimer);
  const status = $('status');
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle('error', error);
  if (!error) statusTimer = setTimeout(() => { status.hidden = true; }, 3000);
}

function button(text, action, className) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  element.addEventListener('click', action);
  return element;
}

async function run(command, ...args) {
  if (busy) return;
  busy = true;
  try {
    update(await window.workspace.command(command, ...args));
  } catch (error) {
    report(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
  } finally {
    busy = false;
  }
}

function update(snapshot) {
  state = snapshot;
  if (selectedCategory && !state.categories.some(category => category.id === selectedCategory)) {
    selectedCategory = null;
  }
  render();
  if (snapshot.message) report(snapshot.message);
}

function row(label, marker, selected, action) {
  const element = button('', action, 'library-row');
  const title = document.createElement('span');
  const icon = document.createElement('span');
  icon.className = 'marker';
  icon.textContent = marker;
  icon.setAttribute('aria-hidden', 'true');
  title.className = 'label';
  title.textContent = label;
  element.classList.toggle('selected', selected);
  element.append(icon, title);
  return element;
}

function categoryRow(category, indentHasContent) {
  const id = category?.id ?? null;
  const isCollapsed = collapsed.has(id);
  const item = row(category?.name ?? '未分类', indentHasContent && !isCollapsed ? '▾' : '▸', id === selectedCategory, () => {
    if (selectedCategory === id && indentHasContent && !isCollapsed) collapsed.add(id);
    else collapsed.delete(id);
    selectedCategory = id;
    renderLibrary();
  });
  item.dataset.category = id ?? '';
  if (indentHasContent) item.setAttribute('aria-expanded', String(!isCollapsed));
  return item;
}

function noteRow(note) {
  const item = row(note.name, '▤', note.id === state.activeId, () => run('open-note', note.id));
  item.title = note.path;
  item.draggable = true;
  item.addEventListener('dragstart', event => {
    event.dataTransfer.setData('application/x-mdai-note', note.id);
    event.dataTransfer.effectAllowed = 'move';
  });
  return item;
}

function renderLibrary() {
  const tree = $('library');
  const term = filter.value.trim().toLowerCase();
  $('collection-actions').hidden = !selectedCategory;
  if (term) {
    tree.replaceChildren(...state.notes.filter(note => note.name.toLowerCase().includes(term)).map(noteRow));
    return;
  }
  const categories = Map.groupBy(state.categories, category => category.parentId);
  const notes = Map.groupBy(state.notes, note => note.categoryId);
  function renderCategory(category, children = []) {
    const id = category?.id ?? null;
    const childNotes = notes.get(id) ?? [];
    const content = document.createDocumentFragment();
    content.append(categoryRow(category, Boolean(childNotes.length || children.length)));
    if (!collapsed.has(id) && (children.length || childNotes.length)) {
      const nested = document.createElement('div');
      nested.className = 'category-group';
      nested.append(...children.map(child => renderCategory(child, categories.get(child.id))), ...childNotes.map(noteRow));
      content.append(nested);
    }
    return content;
  }
  tree.replaceChildren(renderCategory(null), ...(categories.get(null) ?? []).map(category => renderCategory(category, categories.get(category.id))));
}

function render() {
  renderLibrary();
  const active = state.tabs.find(tab => tab.id === state.activeId);
  const tabs = state.tabs.map(note => {
    const element = document.createElement('div');
    element.className = 'tab';
    element.classList.toggle('active', note.id === state.activeId);
    const open = button(note.name, () => run('open-note', note.id), 'tab-open');
    open.setAttribute('role', 'tab');
    open.setAttribute('aria-selected', String(note.id === state.activeId));
    open.title = note.path;
    const close = button('×', () => run('close-tab', note.id), 'tab-close');
    close.setAttribute('aria-label', `关闭 ${note.name}`);
    element.append(open, close);
    return element;
  });
  $('tabs').replaceChildren(...tabs);
  $('tabs').querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('empty').hidden = Boolean(active);
  $('save-note').disabled = !active;
  renderPlugins();
  $('note-menu').hidden = !active;
  $('location').textContent = active?.path ?? '笔记工作区';
  $('location').title = active?.path ?? '';
  const edit = $('edit-mode');
  edit.disabled = !active || !state.markdown;
  edit.textContent = state.editMode ? '退出编辑' : '编辑模式';
  edit.title = state.editMode ? '恢复进入编辑模式前的显示方式' : '打开实时预览与源码编辑工作台';
  edit.setAttribute('aria-pressed', String(Boolean(state.editMode)));
  for (const mode of modeButtons) {
    mode.disabled = !active || state.editMode || (!state.markdown && mode.dataset.mode !== 'source');
    mode.setAttribute('aria-pressed', String(Boolean(active) && mode.dataset.mode === state.activeMode));
  }
}

function renderPlugins() {
  const plugins = state.plugins ?? [];
  for (const button of pluginButtons) {
    const plugin = plugins.find(item => item.id === button.dataset.pluginId);
    button.hidden = !plugin;
    if (!plugin) continue;
    button.setAttribute('aria-pressed', String(plugin.visible));
    button.title = plugin.name;
  }
  for (const slot of ['left', 'right']) {
    const width = state.panelWidths?.[slot] ?? 0;
    document.documentElement.style.setProperty(`--${slot}-panel-width`, `${width}px`);
    const pane = $(`${slot}-plugin`);
    const plugin = plugins.find(item => item.slot === slot && item.visible);
    pane.hidden = !plugin;
    if (!plugin) continue;
    pane.dataset.id = plugin.id;
    pane.querySelector('strong').textContent = plugin.name;
    pane.querySelector('[data-plugin-action="reload"]').disabled = plugin.status === 'loading';
    const status = pane.querySelector('.plugin-status');
    status.hidden = plugin.status === 'ready';
    status.textContent = plugin.status === 'error' ? plugin.error : '正在载入…';
  }
}

async function showDialog(dialog) {
  await window.workspace.command('set-overlay', true);
  dialog.returnValue = '';
  try {
    return await new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'save'), { once: true });
      dialog.showModal();
    });
  } finally {
    await window.workspace.command('set-overlay', false);
  }
}

async function editCategory(category) {
  if (busy) return;
  const parentId = category ? category.parentId : selectedCategory;
  $('category-title').textContent = category ? '重命名分类' : '新建分类';
  $('category-name').value = category?.name ?? '';
  if (await showDialog(categoryDialog)) {
    collapsed.delete(parentId);
    await run('save-category', { id: category?.id, parentId, name: $('category-name').value });
  }
}

async function confirm(title, message) {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  return showDialog(confirmDialog);
}

function bind(id, handler) {
  $(id).addEventListener('click', () => {
    $(id).closest('details')?.removeAttribute('open');
    Promise.resolve(handler()).catch(error => report(error.message, true));
  });
}

if (new URLSearchParams(location.search).get('titlebar') === 'compact') {
  const titlebar = $('window-bar');
  titlebar.append(document.querySelector('.toolbar'));
  for (const item of titlebar.querySelectorAll('[data-app-menu]')) {
    item.addEventListener('click', () => {
      const { left, bottom } = item.getBoundingClientRect();
      void run('application-menu', item.dataset.appMenu, Math.round(left), Math.round(bottom));
    });
  }
  document.body.classList.add('compact-titlebar');
  sidebar.querySelector('.brand strong').textContent = '笔记库';
  titlebar.hidden = false;
}

bind('new-note', () => run('new-note', selectedCategory));
bind('import-files', () => run('import-files', selectedCategory));
bind('empty-import', () => run('import-files', selectedCategory));
bind('import-folder', () => run('import-folder', selectedCategory));
bind('save-note', () => run('save-note'));
for (const button of pluginButtons) {
  const id = button.dataset.pluginId;
  button.addEventListener('click', () => run('toggle-plugin', id));
  button.addEventListener('contextmenu', event => {
    event.preventDefault();
    void run('plugin-menu', id);
  });
}
for (const button of document.querySelectorAll('[data-plugin-action]')) {
  button.addEventListener('click', () => {
    const id = button.closest('.plugin-pane').dataset.id;
    if (id) void run(button.dataset.pluginAction === 'reload' ? 'reload-plugin' : 'toggle-plugin', id);
  });
}
bind('add-category', () => editCategory());
bind('rename-category', () => editCategory(state.categories.find(category => category.id === selectedCategory)));
bind('reveal-note', () => run('reveal-note', state.activeId));
bind('move-note', async () => {
  if (busy || !state.activeId) return;
  const active = state.notes.find(note => note.id === state.activeId);
  const byId = new Map(state.categories.map(category => [category.id, category]));
  const fullName = category => category.parentId ? `${fullName(byId.get(category.parentId))} / ${category.name}` : category.name;
  const target = $('move-target');
  target.replaceChildren(new Option('未分类', ''), ...state.categories.map(category => new Option(fullName(category), category.id)));
  target.value = active.categoryId ?? '';
  if (await showDialog(moveDialog)) await run('move-note', active.id, target.value || null);
});
bind('remove-note', async () => {
  if (busy || !state.activeId) return;
  const id = state.activeId;
  if (await confirm('移除文件入口', '从笔记库移除此文件入口，磁盘上的原文件会保留。')) await run('remove-note', id);
});
bind('remove-category', async () => {
  if (busy || !selectedCategory) return;
  const id = selectedCategory;
  if (await confirm('移除分类', '分类中的文件入口和子分类将移至上一级。')) await run('remove-category', id);
});

bind('edit-mode', () => run('toggle-edit-mode'));
modeButtons.forEach(mode => mode.addEventListener('click', () => run('set-mode', mode.dataset.mode)));
filter.addEventListener('input', renderLibrary);
document.addEventListener('click', event => {
  for (const menu of document.querySelectorAll('details[open]')) if (!menu.contains(event.target)) menu.open = false;
});

sidebar.addEventListener('dragover', event => {
  const types = event.dataTransfer.types;
  if (!types.includes('Files') && !types.includes('application/x-mdai-note')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = types.includes('Files') ? 'copy' : 'move';
  sidebar.classList.add('dragging');
  sidebar.querySelector('.drop-target')?.classList.remove('drop-target');
  event.target.closest('[data-category]')?.classList.add('drop-target');
});
sidebar.addEventListener('dragleave', event => {
  if (!sidebar.contains(event.relatedTarget)) sidebar.classList.remove('dragging');
});
sidebar.addEventListener('drop', async event => {
  event.preventDefault();
  sidebar.classList.remove('dragging');
  sidebar.querySelector('.drop-target')?.classList.remove('drop-target');
  if (busy) return;
  const category = event.target.closest('[data-category]');
  const categoryId = category ? category.dataset.category || null : selectedCategory;
  const note = event.dataTransfer.getData('application/x-mdai-note');
  if (note) {
    await run('move-note', note, categoryId);
    return;
  }
  busy = true;
  try {
    update(await window.workspace.importDrop([...event.dataTransfer.files], categoryId));
  } catch (error) {
    report(error.message, true);
  } finally {
    busy = false;
  }
});

window.workspace.onChange(update);
render();
void run('snapshot');
