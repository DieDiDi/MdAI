const $ = id => document.getElementById(id);
const sidebar = $('sidebar');
const filter = $('filter');
const sameLevelSort = $('same-level-sort');
const compactTitlebar = new URLSearchParams(location.search).get('titlebar') === 'compact';
const categoryDialog = $('category-dialog');
const moveDialog = $('move-dialog');
const confirmDialog = $('confirm-dialog');
const noteContextMenu = $('note-context-menu');
const categoryContextMenu = $('category-context-menu');
if (compactTitlebar) document.querySelector('[data-mode="split"]').remove();
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const pluginButtons = [...document.querySelectorAll('[data-plugin-id]')];
const categoryDragType = 'application/x-mdai-category';
const categoryIcons = new Map([
  ['', '无图标'], ['folder', '文件夹'], ['tools', '工具'], ['star', '星标'],
  ['flag', '旗帜'], ['briefcase', '公文包'], ['pen', '写作'], ['check', '待办'],
  ['spark', '灵感'], ['heart', '爱心'], ['music', '音乐'], ['code', '代码'],
  ['book', '书页'], ['diamond', '菱形'], ['flask', '实验'], ['cube', '立方体'],
]);
const portableIcons = new Map(Object.entries({
  pencil: 'pen', checkmark: 'check', checklist: 'check', 'list.bullet': 'check', sparkles: 'spark',
  'music.note': 'music', 'chevron.left.forwardslash.chevron.right': 'code', 'diamond.fill': 'diamond',
  'book.closed': 'book', 'wrench.and.screwdriver': 'tools', 'hammer.fill': 'tools',
  'testtube.2': 'flask', 'folder.fill': 'folder', 'star.fill': 'star', 'briefcase.fill': 'briefcase',
  'flag.fill': 'flag', 'heart.fill': 'heart',
}));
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
const portableColors = new Map(Object.entries({
  '#E03131': 'red', '#E8590C': 'orange', '#F08C00': 'yellow', '#2F9E44': 'green',
  '#099268': 'teal', '#1971C2': 'blue', '#6741D9': 'purple', '#C2255C': 'pink', '#343A40': 'slate',
}));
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

function iconElement(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', '#icon-' + name);
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function categoryIcon(icon) {
  return portableIcons.get(icon) ?? (categoryIcons.has(icon) ? icon : '');
}

function paintCategorySymbol(element, color) {
  const preset = portableColors.get(color.toUpperCase());
  element.dataset.categoryColor = preset ?? color;
  element.style.setProperty('--category-color', !preset && /^#[0-9a-f]{6}$/i.test(color) ? color : '');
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

function categoryRow(category, indentHasContent, noteCount) {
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
  paintCategorySymbol(item, category.color ?? '');
  if (category.icon) {
    const symbol = document.createElement('span');
    symbol.className = 'category-symbol';
    symbol.append(iconElement(categoryIcon(category.icon) || 'folder'));
    item.insertBefore(symbol, item.querySelector('.label'));
  }
  if (compactTitlebar) {
    const count = document.createElement('span');
    count.className = 'category-count';
    count.textContent = String(noteCount);
    count.setAttribute('aria-hidden', 'true');
    item.append(count);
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
  const item = row(note.name, '', note.id === state.activeId, () => run('open-note', note.id));
  item.querySelector('.marker').append(iconElement('file'));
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

  if (menu === noteContextMenu) $('context-remove-note').hidden = Boolean(state.workspace) &&
    state.notes.find(note => note.id === id)?.categoryId == null;

  const { width, height } = menu.getBoundingClientRect();
  const sidebarBounds = sidebar.getBoundingClientRect();
  const { left, bottom } = item.getBoundingClientRect();
  const fromPointer = event.clientX || event.clientY;
  const x = fromPointer ? event.clientX : left;
  const y = fromPointer ? event.clientY : bottom;
  // The editor and plugins render in separate views. Keep the menu inside the library sidebar.
  menu.style.left = `${Math.max(sidebarBounds.left + 4, Math.min(x, sidebarBounds.right - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  menu.querySelector('button:not([hidden])').focus({ preventScroll: true });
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
    content.append(categoryRow(category, Boolean(childNotes.length || children.length), childNotes.length));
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
  const workspace = state.workspace;
  sameLevelSort.checked = state.categorySameLevelOnly !== false;
  $('workspace-name').textContent = workspace?.split(/[/\\]/).filter(Boolean).at(-1) ?? '旧笔记库';
  $('workspace-label').title = workspace ?? '切换笔记库';
  for (const id of ['refresh-workspace', 'reveal-workspace', 'legacy-workspace', 'rename-note',
    'delete-note', 'context-rename-note', 'context-delete-note']) $(id).hidden = !workspace;
  for (const id of ['remove-note', 'context-remove-note']) {
    $(id).textContent = workspace ? '从分类移除' : '移除文件入口';
  }
  $('reveal-note').textContent = workspace ? '显示库内文件' : '显示原文件';
  $('remove-note').hidden = Boolean(workspace) && state.notes.find(note => note.id === state.activeId)?.categoryId == null;
  const active = state.tabs.find(tab => tab.id === state.activeId);
  const tabs = state.tabs.map(note => {
    const element = document.createElement('div');
    element.className = 'tab';
    element.classList.toggle('active', note.id === state.activeId);
    const open = button('', () => run('open-note', note.id), 'tab-open');
    const name = document.createElement('span');
    name.textContent = note.name;
    open.append(iconElement('file'), name);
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
  document.querySelector('.modes').title = state.editMode ? '退出编辑后可切换预览或源码' : '切换显示方式';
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
    const choice = document.createElement('label');
    choice.className = 'category-option';
    choice.title = option;
    if (name === 'color') choice.dataset.categoryColor = value;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = value;
    input.setAttribute('aria-label', option);
    const visual = document.createElement('span');
    visual.className = name === 'icon' ? 'category-symbol' : 'category-swatch';
    if (name === 'icon' && value) visual.append(iconElement(value));
    if (name === 'icon' && !value) visual.textContent = '无';
    visual.setAttribute('aria-hidden', 'true');
    choice.append(input, visual);
    container.append(choice);
  }
}

function renderCategoryPreview(icon, color) {
  $('category-preview-symbol').replaceChildren(...(icon ? [iconElement(categoryIcon(icon) || 'folder')] : []));
  paintCategorySymbol($('category-preview'), color);
  $('category-preview-name').textContent = $('category-name').value.trim() || '分类名称';
}

async function editCategory({ id, parentId = null, name = '', icon = '', color = '' } = {}) {
  if (busy) return;
  let dialogTitle = parentId ? '新建子分类' : '新建分类';
  if (id) dialogTitle = '编辑分类';
  $('category-title').textContent = dialogTitle;
  $('category-name').value = name;
  $('category-appearance').hidden = false;
  categoryDialog.querySelector('[value="save"]').textContent = id ? '保存' : '创建';
  const initial = { icon: categoryIcon(icon) || icon, color: portableColors.get(color.toUpperCase()) ?? color };
  for (const field of categoryDialog.querySelectorAll('input[type="radio"]')) {
    field.checked = field.value === initial[field.name];
  }
  const chosen = field => categoryDialog.querySelector('[name="' + field + '"]:checked')?.value ?? initial[field];
  const preview = () => renderCategoryPreview(chosen('icon'), chosen('color'));
  preview();
  categoryDialog.addEventListener('input', preview);
  try {
    if (await showDialog(categoryDialog)) {
      if (parentId) collapsed.delete(parentId);
      const changes = { id, parentId, name: $('category-name').value };
      for (const field of ['icon', 'color']) {
        const value = chosen(field);
        if (value !== initial[field]) changes[field] = value;
      }
      await run('save-category', changes);
    }
  } finally {
    categoryDialog.removeEventListener('input', preview);
  }
}

async function confirm(title, message) {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  return showDialog(confirmDialog);
}

async function removeNote(id) {
  if (busy || !id) return;
  if (await confirm(state.workspace ? '从分类移除' : '移除文件入口',
    state.workspace ? '文件仍可从工作目录打开。' : '从笔记库移除此文件入口，磁盘上的原文件会保留。')) {
    await run('remove-note', id);
  }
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

function menuAnchor(element) {
  const { left, top, bottom } = element.getBoundingClientRect();
  return [Math.round(left), Math.round(element.id === 'manage-plugins' ? top : bottom)];
}

if (compactTitlebar) {
  const titlebar = $('window-bar');
  const drag = document.createElement('div');
  drag.className = 'window-drag-area';
  titlebar.append($('tabs'), drag, document.querySelector('.toolbar'));
  $('window-library').append($('workspace-menu'));
  document.querySelector('.modes').append(document.querySelector('[data-mode="source"]'));
  filter.closest('.search').remove();
  $('category-sorting').hidden = false;
  $('open-settings').hidden = false;
  $('manage-plugins').hidden = false;
  $('right-plugin').querySelector('[data-plugin-action="reveal"]').hidden = false;
  bind('application-menu', () => run('application-menu', ...menuAnchor($('application-menu'))));
  bind('manage-plugins', () => run('plugins-menu', ...menuAnchor($('manage-plugins'))));
  sameLevelSort.addEventListener('change', async () => {
    await run('category-sort-mode', sameLevelSort.checked);
    sameLevelSort.checked = state.categorySameLevelOnly !== false;
  });
  $('note-menu').querySelector('summary').addEventListener('click', async event => {
    event.preventDefault();
    const activeId = state.activeId;
    const items = [...$('note-menu').querySelectorAll('.menu button:not([hidden])')];
    try {
      const id = await window.workspace.noteMenu(
        items.map(item => ({ id: item.id, label: item.textContent })), ...menuAnchor(event.currentTarget));
      if (state.activeId === activeId) items.find(item => item.id === id)?.click();
    } catch (error) {
      report(error.message, true);
    }
  });
  document.body.classList.add('compact-titlebar');
  titlebar.hidden = false;
}

async function noteName(id = null) {
  if (busy) return;
  const note = state.notes.find(item => item.id === id);
  if (id && !note) return;
  $('note-name-title').textContent = id ? '改名' : '新建笔记';
  const field = $('note-name');
  field.value = note ? note.name.replace(/\.[^.]+$/, '') : '未命名';
  if (await showDialog($('note-name-dialog'))) {
    if (id) await run('rename-note', id, field.value);
    else await run('create-workspace-note', field.value, selectedCategory);
  }
}

async function deleteNote(id) {
  const note = state.notes.find(item => item.id === id);
  if (!note || busy) return;
  $('confirm-dialog').querySelector('[value="save"]').textContent = '移到回收站';
  try {
    if (await confirm('删除库内文件', '「' + note.name + '」将移到系统回收站。')) await run('delete-note', id);
  } finally {
    $('confirm-dialog').querySelector('[value="save"]').textContent = '移除';
  }
}

for (const id of ['open-workspace', 'migrate-workspace', 'refresh-workspace', 'reveal-workspace', 'legacy-workspace']) {
  bind(id, () => run(id));
}
bind('new-note', () => state.workspace ? noteName() : run('new-note', selectedCategory));
bind('rename-note', () => noteName(state.activeId));
bind('delete-note', () => deleteNote(state.activeId));
bind('context-rename-note', onSidebarMenu(noteContextMenu, noteName));
bind('context-delete-note', onSidebarMenu(noteContextMenu, deleteNote));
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
  const commands = { reload: 'reload-plugin', reveal: 'reveal-plugin', hide: 'toggle-plugin' };
  button.addEventListener('click', () => {
    const id = button.closest('.plugin-pane').dataset.id;
    if (id) void run(commands[button.dataset.pluginAction], id);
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
  if (!row) return null;
  const id = row.dataset.category || null;
  if (id === draggedCategory.id) return null;
  const category = state.categories.find(item => item.id === id);
  const sameLevel = category?.parentId === draggedCategory.parentId;
  const { top, height } = row.getBoundingClientRect();
  const hover = (event.clientY - top) / height;
  const allowMove = compactTitlebar && !sameLevelSort.checked;
  if (sameLevel && (!allowMove || hover < .25 || hover > .75)) {
    return { row, id, insertion: hover >= .5 ? 'after' : 'before' };
  }
  if (!allowMove || id === draggedCategory.parentId) return null;
  for (let parent = category; parent; parent = state.categories.find(item => item.id === parent.parentId)) {
    if (parent.id === draggedCategory.id) return null;
  }
  return { row, id, insertion: 'inside' };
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
      categoryDropRow.dataset.categoryInsert = target.insertion;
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
    if (target && matchesSource) {
      if (target.insertion === 'inside') {
        collapsed.delete(target.id);
        await run('move-category', sourceId, target.id);
      } else {
        await run('reorder-category', sourceId, target.id, target.insertion === 'after');
      }
    }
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
