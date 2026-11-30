const $ = id => document.getElementById(id);
const sidebar = $('sidebar');
const filter = $('filter');
const categoryDialog = $('category-dialog');
const moveDialog = $('move-dialog');
const confirmDialog = $('confirm-dialog');
const noteContextMenu = $('note-context-menu');
const categoryContextMenu = $('category-context-menu');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const pluginButtons = [...document.querySelectorAll('[data-plugin-id]')];
const categoryDragType = 'application/x-mdai-category';
const categoryIcons = new Map([
  ['', ['无图标', '']],
  ['folder', ['文件夹', '▰']],
  ['star', ['星标', '★']],
  ['flag', ['旗帜', '⚑']],
  ['book', ['书页', '▤']],
  ['pen', ['写作', '✎']],
  ['check', ['待办', '✓']],
  ['spark', ['灵感', '✦']],
  ['heart', ['爱心', '♥']],
  ['music', ['音乐', '♪']],
  ['code', ['代码', '⌘']],
  ['diamond', ['菱形', '◆']],
]);
const categoryColors = new Map([
  ['', '默认颜色'],
  ['red', '红色'],
  ['orange', '橙色'],
  ['yellow', '金色'],
  ['green', '绿色'],
  ['teal', '青色'],
  ['blue', '蓝色'],
  ['purple', '紫色'],
  ['pink', '粉色'],
  ['slate', '灰色'],
]);
let state = { categories: [], notes: [], tabs: [], activeId: null };
let selectedCategory = null;
let sidebarMenuTarget = null;
let draggedCategory = null;
let categoryDropRow = null;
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
  if (!category) return item;

  item.draggable = true;
  if (category.color && categoryColors.has(category.color)) item.dataset.categoryColor = category.color;
  const glyph = categoryIcons.get(category.icon)?.[1];
  if (glyph) {
    const symbol = document.createElement('span');
    symbol.className = 'category-symbol';
    symbol.textContent = glyph;
    symbol.setAttribute('aria-hidden', 'true');
    item.insertBefore(symbol, item.querySelector('.label'));
  }
  item.addEventListener('contextmenu', event => showSidebarMenu(event, categoryContextMenu, id));
  item.addEventListener('dragstart', event => {
    if (busy) {
      event.preventDefault();
      return;
    }
    closeSidebarMenu();
    draggedCategory = category;
    clearCategoryDrop();
    event.dataTransfer.setData(categoryDragType, id);
    event.dataTransfer.effectAllowed = 'move';
  });
  item.addEventListener('dragend', () => {
    draggedCategory = null;
    clearCategoryDrop();
  });
  return item;
}

function noteRow(note) {
  const item = row(note.name, '▤', note.id === state.activeId, () => run('open-note', note.id));
  item.title = note.path;
  item.draggable = true;
  item.addEventListener('contextmenu', event => showSidebarMenu(event, noteContextMenu, note.id));
  item.addEventListener('dragstart', event => {
    event.dataTransfer.setData('application/x-mdai-note', note.id);
    event.dataTransfer.effectAllowed = 'move';
  });
  return item;
}

function closeSidebarMenu() {
  const menu = sidebarMenuTarget?.menu;
  if (menu?.matches(':popover-open')) menu.hidePopover();
  sidebarMenuTarget = null;
}

function showSidebarMenu(event, menu, id) {
  event.preventDefault();
  if (busy) return;
  const item = event.currentTarget;
  closeSidebarMenu();
  sidebarMenuTarget = { menu, id };
  item.focus({ preventScroll: true });
  menu.showPopover();

  const { width, height } = menu.getBoundingClientRect();
  const sidebarBounds = sidebar.getBoundingClientRect();
  const { left, bottom } = item.getBoundingClientRect();
  const fromPointer = event.clientX || event.clientY;
  const x = fromPointer ? event.clientX : left;
  const y = fromPointer ? event.clientY : bottom;
  // The editor and plugins render in separate views. Keep the menu inside the library sidebar.
  menu.style.left = `${Math.max(sidebarBounds.left + 4, Math.min(x, sidebarBounds.right - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  menu.querySelector('button').focus({ preventScroll: true });
}

function renderLibrary() {
  closeSidebarMenu();
  clearCategoryDrop();
  const tree = $('library');
  const term = filter.value.trim().toLowerCase();
  if (term) {
    tree.replaceChildren(...state.notes.filter(note => note.name.toLowerCase().includes(term)).map(noteRow));
    return;
  }
  const categories = Map.groupBy(state.categories, category => category.parentId);
  for (const siblings of categories.values()) {
    siblings.sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER));
  }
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

function buildCategoryOptions(container, name, choices) {
  for (const [value, option] of choices) {
    const [label, glyph] = name === 'icon' ? option : [option, ''];
    const choice = document.createElement('label');
    choice.className = 'category-option';
    choice.title = label;
    if (name === 'color') choice.dataset.categoryColor = value;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    input.setAttribute('aria-label', label);
    const visual = document.createElement('span');
    visual.className = name === 'icon' ? 'category-symbol' : 'category-swatch';
    visual.textContent = name === 'icon' ? glyph || '–' : '';
    visual.setAttribute('aria-hidden', 'true');
    choice.append(input, visual);
    container.append(choice);
  }
}

async function editCategory({ id, parentId = null, name = '', icon = '', color = '' } = {}) {
  if (busy) return;
  let dialogTitle = parentId ? '新建子分类' : '新建分类';
  if (id) dialogTitle = '编辑分类';
  $('category-title').textContent = dialogTitle;
  $('category-name').value = name;
  $('category-appearance').hidden = !id;
  const fields = categoryDialog.querySelector('form').elements;
  if (id) {
    fields.namedItem('icon').value = categoryIcons.has(icon) ? icon : '';
    fields.namedItem('color').value = categoryColors.has(color) ? color : '';
  }
  if (await showDialog(categoryDialog)) {
    if (parentId) collapsed.delete(parentId);
    const changes = { id, parentId, name: $('category-name').value };
    if (id) {
      changes.icon = fields.namedItem('icon').value;
      changes.color = fields.namedItem('color').value;
    }
    await run('save-category', changes);
  }
}

async function confirm(title, message) {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  return showDialog(confirmDialog);
}

async function removeNote(id) {
  if (busy || !id) return;
  if (await confirm('移除文件入口', '从笔记库移除此文件入口，磁盘上的原文件会保留。')) await run('remove-note', id);
}

function onSidebarMenu(menu, action) {
  return () => {
    if (sidebarMenuTarget?.menu !== menu || !menu.matches(':popover-open')) return;
    const { id } = sidebarMenuTarget;
    closeSidebarMenu();
    return action(id);
  };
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
bind('open-settings', () => run('open-settings'));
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
bind('context-add-subcategory', onSidebarMenu(categoryContextMenu, parentId => editCategory({ parentId })));
buildCategoryOptions($('category-icon-options'), 'icon', categoryIcons);
buildCategoryOptions($('category-color-options'), 'color', categoryColors);
bind('context-edit-category', onSidebarMenu(categoryContextMenu, id => {
  const category = state.categories.find(item => item.id === id);
  if (category) return editCategory(category);
}));
bind('reveal-note', () => run('reveal-note', state.activeId));
bind('context-reveal-note', onSidebarMenu(noteContextMenu, id => run('reveal-note', id)));
bind('context-remove-note', onSidebarMenu(noteContextMenu, removeNote));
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
bind('remove-note', () => removeNote(state.activeId));
bind('context-remove-category', onSidebarMenu(categoryContextMenu, async id => {
  if (busy) return;
  if (await confirm('移除分类', '分类中的文件入口和子分类将移至上一级。')) await run('remove-category', id);
}));

bind('edit-mode', () => run('toggle-edit-mode'));
modeButtons.forEach(mode => mode.addEventListener('click', () => run('set-mode', mode.dataset.mode)));
filter.addEventListener('input', renderLibrary);
window.addEventListener('blur', closeSidebarMenu);
document.addEventListener('click', event => {
  for (const menu of document.querySelectorAll('details[open]')) if (!menu.contains(event.target)) menu.open = false;
});

function clearCategoryDrop() {
  categoryDropRow?.removeAttribute('data-category-insert');
  categoryDropRow = null;
}

function categoryDropAt(event) {
  if (!draggedCategory || busy) return null;
  const row = event.target.closest('[data-category]');
  const category = state.categories.find(item => item.id === row?.dataset.category);
  if (!category || category.id === draggedCategory.id || category.parentId !== draggedCategory.parentId) return null;
  const { top, height } = row.getBoundingClientRect();
  return { row, id: category.id, after: event.clientY >= top + height / 2 };
}

sidebar.addEventListener('dragover', event => {
  const types = event.dataTransfer.types;
  if (types.includes(categoryDragType)) {
    event.preventDefault();
    const target = categoryDropAt(event);
    if (target?.row !== categoryDropRow) clearCategoryDrop();
    event.dataTransfer.dropEffect = target ? 'move' : 'none';
    if (target) {
      categoryDropRow = target.row;
      categoryDropRow.dataset.categoryInsert = target.after ? 'after' : 'before';
    }
    return;
  }
  if (!types.includes('Files') && !types.includes('application/x-mdai-note')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = types.includes('Files') ? 'copy' : 'move';
  sidebar.classList.add('dragging');
  sidebar.querySelector('.drop-target')?.classList.remove('drop-target');
  event.target.closest('[data-category]')?.classList.add('drop-target');
});
sidebar.addEventListener('dragleave', event => {
  if (!sidebar.contains(event.relatedTarget)) {
    sidebar.classList.remove('dragging');
    clearCategoryDrop();
  }
});
sidebar.addEventListener('drop', async event => {
  event.preventDefault();
  sidebar.classList.remove('dragging');
  sidebar.querySelector('.drop-target')?.classList.remove('drop-target');
  if (event.dataTransfer.types.includes(categoryDragType)) {
    const target = categoryDropAt(event);
    const sourceId = event.dataTransfer.getData(categoryDragType);
    const matchesSource = sourceId === draggedCategory?.id;
    draggedCategory = null;
    clearCategoryDrop();
    if (target && matchesSource) await run('reorder-category', sourceId, target.id, target.after);
    return;
  }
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
