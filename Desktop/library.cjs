const { randomUUID } = require('node:crypto');
const { readdir, realpath, stat } = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const markdownExtensions = ['.md', '.markdown', '.mdx'];
const skipDirectories = new Set(['.git', 'node_modules']);

async function scanNotes(entries) {
  const files = new Set();
  const skipped = [];
  const directories = new Set();
  const pending = entries.map(filePath => ({ filePath, selected: true }));
  while (pending.length) {
    const { filePath, selected } = pending.pop();
    try {
      const target = await realpath(filePath);
      const info = await stat(target);
      if (info.isDirectory() && !directories.has(target)) {
        directories.add(target);
        for (const child of await readdir(target, { withFileTypes: true })) {
          if (child.isFile() || (child.isDirectory() && !skipDirectories.has(child.name))) {
            pending.push({ filePath: path.join(target, child.name), selected: false });
          }
        }
      } else if (info.isFile() && markdownExtensions.includes(path.extname(target).toLowerCase())) {
        files.add(target);
      } else if (selected && !info.isDirectory()) {
        skipped.push(filePath);
      }
    } catch {
      skipped.push(filePath);
    }
  }
  return { files: [...files].sort((a, b) => a.localeCompare(b, 'zh-Hans')), skipped };
}

function openLibrary(databasePath) {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY NOT NULL, parentId TEXT REFERENCES categories(id), name TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS category_names ON categories (coalesce(parentId, ''), name);
    CREATE TABLE IF NOT EXISTS category_options (
      categoryId TEXT PRIMARY KEY NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      position INTEGER,
      icon TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY NOT NULL, path TEXT NOT NULL, pathKey TEXT UNIQUE NOT NULL,
      categoryId TEXT REFERENCES categories(id)
    );
  `);

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const findCategory = db.prepare('SELECT parentId, name FROM categories WHERE id = ?');
  const orderedSiblings = db.prepare(`
    SELECT category.id
    FROM categories AS category
    LEFT JOIN category_options AS options ON options.categoryId = category.id
    WHERE category.parentId IS ?
    ORDER BY options.position IS NULL, options.position, category.rowid
  `);
  const savePosition = db.prepare(`
    INSERT INTO category_options (categoryId, position) VALUES (?, ?)
    ON CONFLICT (categoryId) DO UPDATE SET position = excluded.position
  `);
  const saveAppearance = db.prepare(`
    INSERT INTO category_options (categoryId, icon, color) VALUES (?, ?, ?)
    ON CONFLICT (categoryId) DO UPDATE SET icon = coalesce(?, icon), color = coalesce(?, color)
  `);

  function requireCategory(id) {
    const category = findCategory.get(id);
    if (!category) {
      throw new Error('分类已不存在。');
    }
    return category;
  }

  function checkCategory(id) {
    if (id !== null) requireCategory(id);
  }

  function siblingIds(parentId) {
    return orderedSiblings.all(parentId).map(category => category.id);
  }

  function saveOrder(ids) {
    ids.forEach((id, position) => savePosition.run(id, position));
  }

  return {
    snapshot() {
      const categories = db.prepare(`
        SELECT category.*, options.position, coalesce(options.icon, '') AS icon, coalesce(options.color, '') AS color
        FROM categories AS category
        LEFT JOIN category_options AS options ON options.categoryId = category.id
        ORDER BY category.rowid
      `).all();
      const notes = db.prepare('SELECT id, path, categoryId FROM notes ORDER BY rowid').all()
        .map(note => ({ ...note, name: path.basename(note.path) }));
      return { categories, notes };
    },
    note(id) {
      const note = db.prepare('SELECT id, path, categoryId FROM notes WHERE id = ?').get(id);
      if (!note) throw new Error('文件入口已不存在。');
      return { ...note, name: path.basename(note.path) };
    },
    addNotes(files, categoryId) {
      checkCategory(categoryId);
      const insert = db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?) ON CONFLICT(pathKey) DO NOTHING');
      const find = db.prepare('SELECT id FROM notes WHERE pathKey = ?');
      return transaction(() => {
        let added = 0;
        const ids = [];
        for (const file of files) {
          const key = process.platform === 'win32' ? file.toLowerCase() : file;
          added += insert.run(randomUUID(), file, key, categoryId).changes;
          ids.push(find.get(key).id);
        }
        return { ids, added };
      });
    },
    saveCategory({ id, parentId, name, icon, color }) {
      const title = name.trim().normalize('NFC');
      if (!title || title.length > 80) throw new Error('分类名称须为 1 到 80 个字符。');
      const hasAppearance = icon !== undefined || color !== undefined;
      if (![icon, color].every(value => value === undefined || typeof value === 'string' && /^[a-z]{0,24}$/.test(value))) {
        throw new Error('分类的图标或颜色无效。');
      }
      transaction(() => {
        // Editing an existing category always uses its current parent.
        const editing = id != null;
        const parent = editing ? requireCategory(id).parentId : parentId;
        checkCategory(parent);
        if (db.prepare('SELECT id FROM categories WHERE parentId IS ? AND name = ? AND id IS NOT ?')
          .get(parent, title, id ?? null)) throw new Error('已有同名分类。');
        const categoryId = id ?? randomUUID();
        if (editing) db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(title, id);
        else db.prepare('INSERT INTO categories VALUES (?, ?, ?)').run(categoryId, parent, title);
        if (hasAppearance) saveAppearance.run(categoryId, icon ?? '', color ?? '', icon ?? null, color ?? null);
      });
    },
    reorderCategory(id, anchorId, after) {
      if (typeof id !== 'string' || typeof anchorId !== 'string' || typeof after !== 'boolean') {
        throw new Error('分类排序参数无效。');
      }
      if (id === anchorId) return;
      transaction(() => {
        const { parentId } = requireCategory(id);
        if (requireCategory(anchorId).parentId !== parentId) throw new Error('只能调整同级分类的顺序。');
        const ids = siblingIds(parentId);
        const oldPosition = ids.indexOf(id);
        ids.splice(oldPosition, 1);
        const position = ids.indexOf(anchorId) + Number(after);
        if (position === oldPosition) return;
        ids.splice(position, 0, id);
        saveOrder(ids);
      });
    },
    moveCategory(id, parentId) {
      transaction(() => {
        const { name, parentId: previousParent } = requireCategory(id);
        if (previousParent === parentId) return;
        for (let ancestor = parentId; ancestor !== null; ancestor = requireCategory(ancestor).parentId) {
          if (ancestor === id) throw new Error('不能将分类移到自身或子分类下。');
        }
        const order = siblingIds(parentId);
        if (db.prepare('SELECT id FROM categories WHERE parentId IS ? AND name = ?').get(parentId, name)) {
          throw new Error('目标位置已有同名分类。');
        }
        db.prepare('UPDATE categories SET parentId = ? WHERE id = ?').run(parentId, id);
        saveOrder([...order, id]);
        saveOrder(siblingIds(previousParent));
      });
    },
    removeCategory(id) {
      transaction(() => {
        const category = findCategory.get(id);
        if (!category) return;
        const children = siblingIds(id);
        const peers = siblingIds(category.parentId);
        db.prepare('UPDATE notes SET categoryId = ? WHERE categoryId = ?').run(category.parentId, id);
        db.prepare('UPDATE categories SET parentId = ? WHERE parentId = ?').run(category.parentId, id);
        db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        peers.splice(peers.indexOf(id), 1, ...children);
        saveOrder(peers);
      });
    },
    moveNote(id, categoryId) {
      checkCategory(categoryId);
      db.prepare('UPDATE notes SET categoryId = ? WHERE id = ?').run(categoryId, id);
    },
    removeNote(id) {
      db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    },
    close() {
      db.close();
    },
  };
}

module.exports = { markdownExtensions, openLibrary, scanNotes };
