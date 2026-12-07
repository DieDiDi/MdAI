const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { markdownExtensions } = require('./library.cjs');
const { isUtf8 } = require('node:buffer');
const { rewriteMarkdownAttachments } = require('../Sources/NotesManagerFeature/markdown-attachments.js');

const key = value => value.normalize('NFC').toLowerCase();
const identifier = () => randomUUID().toUpperCase();
const time = () => Date.now() / 1000 - 978307200;

function validName(input, extension = '.md') {
  if (typeof input !== 'string') throw new Error('请输入有效的文件名。');
  const name = input.trim();
  const stem = extension && name.toLowerCase().endsWith(extension.toLowerCase())
    ? name.slice(0, -extension.length) : name;
  if (!stem || /^[.]|[. ]$/.test(stem) || /[<>:"/\\|?*\x00-\x1f]/.test(stem) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) throw new Error('请输入有效的文件名。');
  return stem + extension;
}

function relative(root, file) {
  const segments = path.relative(root, file).split(path.sep);
  if (path.isAbsolute(path.relative(root, file)) ||
      segments.some(part => !part || part === '..' || part.includes(':') && process.platform === 'win32') ||
      key(segments[0]) === '.mdai') throw new Error('文件不在当前工作目录内。');
  return segments.join('/');
}

function unique(directory, name) {
  const { name: stem, ext } = path.parse(name);
  const names = new Set(fs.readdirSync(directory).map(key));
  let candidate = name;
  for (let count = 2; names.has(key(candidate)); count++) candidate = stem + ' (' + count + ')' + ext;
  return path.join(directory, candidate);
}

function importAttachments(source, target, root, copies, created) {
  if (!markdownExtensions.includes(path.extname(source).toLowerCase())) return;
  const bytes = fs.readFileSync(target);
  if (!isUtf8(bytes)) return;
  const markdown = bytes.toString('utf8');
  const parent = path.dirname(target);
  let assets;
  const added = new Map();
  try {
    const text = rewriteMarkdownAttachments(markdown, reference => {
      const file = path.resolve(path.dirname(source), reference);
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
      const original = fs.realpathSync(file);
      let copy = copies.get(original) ?? added.get(original);
      if (!copy) {
        if (original.startsWith(root + path.sep)) {
          if (key(path.relative(root, original).split(path.sep)[0]) === '.mdai') return null;
          copy = original;
        } else {
          if (markdownExtensions.includes(path.extname(original).toLowerCase())) return null;
          if (!assets) {
            const folder = unique(parent, path.parse(target).name + '.assets');
            fs.mkdirSync(folder);
            assets = folder;
          }
          copy = unique(assets, path.basename(original));
          fs.copyFileSync(original, copy, fs.constants.COPYFILE_EXCL);
          added.set(original, copy);
        }
      }
      return path.relative(parent, copy).split(path.sep).join('/');
    });
    if (text !== markdown) fs.writeFileSync(target, text);
    if (assets) created.push(assets);
    for (const [original, file] of added) copies.set(original, file);
  } catch (error) {
    if (assets) fs.rmSync(assets, { recursive: true, force: true });
    throw error;
  }
}

const importedIcons = {
  pen: 'pencil', check: 'checkmark', spark: 'sparkles', music: 'music.note',
  code: 'chevron.left.forwardslash.chevron.right', diamond: 'diamond.fill',
  tools: 'wrench.and.screwdriver', briefcase: 'briefcase.fill', flask: 'testtube.2',
};
const importedColors = {
  red: '#E03131', orange: '#E8590C', yellow: '#F08C00', green: '#2F9E44',
  teal: '#099268', blue: '#1971C2', purple: '#6741D9', pink: '#C2255C', slate: '#343A40',
};

function openWorkspace(root) {
  root = fs.realpathSync(root);
  const meta = path.join(root, '.mdai');
  const location = path.join(meta, 'library.sqlite');
  for (const target of [meta, location]) {
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('工作目录索引不能是符号链接。');
  }
  fs.mkdirSync(meta, { recursive: true });
  const db = new DatabaseSync(location);
  const run = (sql, ...parameters) => db.prepare(sql).run(...parameters);
  const get = (sql, ...parameters) => db.prepare(sql).get(...parameters);
  const all = (sql, ...parameters) => db.prepare(sql).all(...parameters);

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function category(id) {
    if (id === null) return null;
    const result = get('SELECT id, name, parent AS parentId FROM categories WHERE id=?', id);
    if (!result) throw new Error('分类已不存在。');
    return result;
  }

  function ensureCategory(name, parent, id = null) {
    const normalized = name.normalize('NFC');
    if (get('SELECT id FROM categories WHERE parent IS ? AND name_key=? AND id IS NOT ?', parent, normalized, id)) {
      throw new Error('已有同名分类。');
    }
    return normalized;
  }

  function insertCategory(id, parent, name, icon, color, position) {
    run('INSERT INTO categories VALUES (?,?,?,?,?,?,?,?,?)',
      id, parent, name, name.normalize('NFC'), icon, color, position, time(), time());
  }

  function siblings(parent) {
    return all('SELECT id FROM categories WHERE parent IS ? ORDER BY position,id', parent).map(row => row.id);
  }

  function saveOrder(ids) {
    ids.forEach((id, order) => run('UPDATE categories SET position=? WHERE id=?', order, id));
  }

  function decode(row) {
    const segments = row.path.split('/');
    if (segments.some(part => !part || part === '.' || part === '..' ||
        (process.platform === 'win32' && /[:\\]/.test(part))) ||
        key(segments[0]) === '.mdai') throw new Error('工作目录中的路径无效。');
    return { ...row, path: path.join(root, ...segments), name: segments.at(-1) };
  }

  function fileAt(file) {
    const stored = relative(root, file);
    const row = get('SELECT id FROM files WHERE path=?', stored);
    if (row || process.platform !== 'win32') return row;
    return all('SELECT id,path FROM files').find(item => key(item.path) === key(stored));
  }

  function isFile(file) {
    try {
      const real = fs.realpathSync(file);
      return (process.platform === 'win32' ? key(real) === key(file) : real.normalize('NFC') === file.normalize('NFC')) &&
        fs.lstatSync(file).isFile();
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
  }

  function add(file, categoryId, id = identifier()) {
    const previous = fileAt(file);
    if (previous) return { id: previous.id, added: 0 };
    run('INSERT INTO files VALUES (?,?,?)', id, relative(root, file), categoryId);
    return { id, added: 1 };
  }

  function discover(directory, parent = null) {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const found = entries.filter(entry => entry.isFile() &&
      markdownExtensions.includes(path.extname(entry.name).toLowerCase()))
      .map(entry => path.join(directory, entry.name)).filter(file => !fileAt(file));
    const nested = entries.filter(entry => entry.isDirectory() &&
      !['.mdai', '.git', 'node_modules'].includes(key(entry.name)))
      .map(entry => discover(path.join(directory, entry.name), directory)).filter(Boolean);
    return found.length || nested.length ? { directory, parent, found, nested } : null;
  }

  function folderCategory(name, parent) {
    const existing = get('SELECT id FROM categories WHERE parent IS ? AND name_key=? ORDER BY position,id',
      parent, name.normalize('NFC'));
    if (existing) return existing.id;
    const id = identifier();
    insertCategory(id, parent, name, '', null, siblings(parent).length);
    return id;
  }

  function registerTree(tree, categoryId = null) {
    if (!tree) return;
    if (tree.parent) categoryId = folderCategory(path.basename(tree.directory), categoryId);
    for (const file of tree.found) add(file, categoryId);
    for (const child of tree.nested) registerTree(child, categoryId);
  }

  const library = {
    root,
    snapshot() {
      return {
        categories: all('SELECT id,parent AS parentId,name,position,icon,coalesce(color,\'\') AS color FROM categories ORDER BY position,id'),
        notes: all('SELECT id,path,category AS categoryId FROM files ORDER BY rowid').map(decode),
      };
    },
    refresh() {
      transaction(() => {
        for (const note of library.snapshot().notes) {
          if (!isFile(note.path)) run('DELETE FROM files WHERE id=?', note.id);
        }
        registerTree(discover(root));
      });
    },
    note(id) {
      const row = get('SELECT id,path,category AS categoryId FROM files WHERE id=?', id);
      if (!row) throw new Error('文件入口已不存在。');
      const note = decode(row);
      if (!isFile(note.path)) throw new Error('文件已移动或被删除，请刷新工作目录。');
      return note;
    },
    addNotes(files, categoryId) {
      category(categoryId);
      const result = { ids: [], added: 0 };
      transaction(() => {
        for (const file of files) {
          const entry = add(file, categoryId);
          result.ids.push(entry.id);
          result.added += entry.added;
        }
      });
      return result;
    },
    importNotes(files, categoryId, sourceFolders = []) {
      category(categoryId);
      const created = [];
      const folders = new Map();
      const copies = new Map();
      const notes = [];
      try {
        return transaction(() => {
          const result = { ids: [], added: 0 };
          for (const source of files) {
            let file = source;
            let parent = categoryId;
            if (!source.startsWith(root + path.sep)) {
              const sourceFolder = sourceFolders.find(folder => source.startsWith(folder + path.sep));
              let directory = root;
              if (sourceFolder) {
                if (!folders.has(sourceFolder)) {
                  const folder = unique(root, path.basename(sourceFolder));
                  fs.mkdirSync(folder);
                  folders.set(sourceFolder, folder);
                  created.push(folder);
                }
                const folder = folders.get(sourceFolder);
                const nested = path.relative(sourceFolder, path.dirname(source));
                directory = path.join(folder, nested);
                fs.mkdirSync(directory, { recursive: true });
                for (const name of [path.basename(folder), ...nested.split(path.sep).filter(Boolean)]) {
                  parent = folderCategory(name, parent);
                }
              }
              file = unique(directory, path.basename(source));
              fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL);
              created.push(file);
              copies.set(source, file);
              notes.push([source, file]);
            }
            const entry = add(file, parent);
            result.ids.push(entry.id);
            result.added += entry.added;
          }
          for (const [source, target] of notes) importAttachments(source, target, root, copies, created);
          return result;
        });
      } catch (error) {
        for (const target of created.reverse()) fs.rmSync(target, { recursive: true, force: true });
        throw error;
      }
    },
    migrate(data) {
      const created = [];
      const failed = [];
      const copies = new Map();
      try {
        transaction(() => {
          for (const item of data.categories) {
            const id = item.id.toUpperCase();
            if (!get('SELECT 1 FROM categories WHERE id=?', id)) {
              insertCategory(id, item.parentId?.toUpperCase() ?? null, item.name,
                importedIcons[item.icon] ?? item.icon, importedColors[item.color] ?? (item.color || null), item.position ?? data.categories.indexOf(item));
            }
          }
          for (const item of data.notes) {
            const id = item.id.toUpperCase();
            if (get('SELECT 1 FROM files WHERE id=?', id)) continue;
            let file;
            try {
              const source = fs.realpathSync(item.path);
              if (!fs.statSync(source).isFile()) throw new Error('请选择一个现有文件。');
              if (source.startsWith(root + path.sep)) file = source;
              else {
                file = unique(root, path.basename(source));
                fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL);
                try { importAttachments(source, file, root, copies, created); }
                catch (error) { fs.rmSync(file, { force: true }); throw error; }
                created.push(file);
              }
            } catch (error) {
              failed.push(item.path + '（' + error.message + '）');
              continue;
            }
            const categoryId = item.categoryId?.toUpperCase() ?? null;
            const entry = add(file, categoryId, id);
            if (!entry.added) run('UPDATE files SET category=? WHERE id=?', categoryId, entry.id);
          }
        });
      } catch (error) {
        for (const file of created.reverse()) fs.rmSync(file, { recursive: true, force: true });
        throw error;
      }
      return failed;
    },
    saveCategory({ id, parentId, name, icon, color }) {
      const title = name.trim();
      if (!title || title.length > 80) throw new Error('分类名称须为 1 到 80 个字符。');
      if (icon !== undefined && (typeof icon !== 'string' || !/^[a-z0-9.-]{0,80}$/.test(icon)) ||
          color !== undefined && (typeof color !== 'string' || !/^(?:[a-z]{0,24}|#[0-9a-f]{6})$/i.test(color))) {
        throw new Error('分类的图标或颜色无效。');
      }
      transaction(() => {
        const parent = id ? category(id).parentId : parentId;
        category(parent);
        const nameKey = ensureCategory(title, parent, id ?? null);
        if (id) {
          run('UPDATE categories SET name=?,name_key=?,icon=coalesce(?,icon),color=coalesce(?,color),updated=? WHERE id=?',
            title, nameKey, icon === undefined ? null : importedIcons[icon] ?? icon,
            color === undefined ? null : importedColors[color] ?? color, time(), id);
        } else insertCategory(identifier(), parent, title, importedIcons[icon] ?? icon ?? '',
          importedColors[color] ?? color ?? null, siblings(parent).length);
      });
    },
    reorderCategory(id, anchor, after) {
      transaction(() => {
        const parent = category(id).parentId;
        if (parent !== category(anchor).parentId) throw new Error('只能调整同级分类的顺序。');
        if (id === anchor) return;
        const order = siblings(parent).filter(peer => peer !== id);
        order.splice(order.indexOf(anchor) + Number(Boolean(after)), 0, id);
        saveOrder(order);
      });
    },
    moveCategory(id, parent) {
      transaction(() => {
        const { name, parentId: previousParent } = category(id);
        if (previousParent === parent) return;
        for (let ancestor = parent; ancestor !== null; ancestor = category(ancestor).parentId) {
          if (ancestor === id) throw new Error('不能将分类移到自身或子分类下。');
        }
        ensureCategory(name, parent);
        const order = siblings(parent);
        run('UPDATE categories SET parent=?,updated=? WHERE id=?', parent, time(), id);
        saveOrder([...order, id]);
        saveOrder(siblings(previousParent));
      });
    },
    removeCategory(id) {
      transaction(() => {
        const parent = category(id).parentId;
        const order = siblings(parent);
        order.splice(order.indexOf(id), 1, ...siblings(id));
        run('UPDATE files SET category=? WHERE category=?', parent, id);
        run('UPDATE categories SET parent=? WHERE parent=?', parent, id);
        run('DELETE FROM categories WHERE id=?', id);
        saveOrder(order);
      });
    },
    moveNote(id, categoryId) {
      category(categoryId);
      run('UPDATE files SET category=? WHERE id=?', categoryId, id);
    },
    removeNote(id) {
      library.moveNote(id, null);
    },
    relocate(id, file) {
      run('UPDATE files SET path=? WHERE id=?', relative(root, file), id);
    },
    forget(id) {
      run('DELETE FROM files WHERE id=?', id);
    },
    close() {
      db.close();
    },
  };

  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
    transaction(() => {
      const version = get('PRAGMA user_version').user_version;
      if (version === 1) return;
      if (version !== 0) throw new Error('笔记索引版本不受支持。');
      db.exec(`
        CREATE TABLE categories(id TEXT PRIMARY KEY NOT NULL, parent TEXT REFERENCES categories(id)
          DEFERRABLE INITIALLY DEFERRED, name TEXT NOT NULL, name_key TEXT NOT NULL, icon TEXT NOT NULL,
          color TEXT, position INTEGER NOT NULL, created REAL NOT NULL, updated REAL NOT NULL);
        CREATE INDEX categories_parent_name ON categories(parent,name_key);
        CREATE TABLE files(id TEXT PRIMARY KEY NOT NULL, path TEXT NOT NULL UNIQUE,
          category TEXT REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE INDEX files_category ON files(category);
        PRAGMA user_version=1;
      `);
    });
    library.refresh();
    return library;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openWorkspace, validName };
