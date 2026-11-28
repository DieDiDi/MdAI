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

  function checkCategory(id) {
    if (id !== null && !db.prepare('SELECT id FROM categories WHERE id = ?').get(id)) {
      throw new Error('分类已不存在。');
    }
  }

  return {
    snapshot() {
      const categories = db.prepare('SELECT * FROM categories ORDER BY rowid').all();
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
    saveCategory({ id, parentId, name }) {
      const title = name.trim().normalize('NFC');
      if (!title || title.length > 80) throw new Error('分类名称须为 1 到 80 个字符。');
      checkCategory(id ?? null);
      checkCategory(parentId);
      if (db.prepare('SELECT id FROM categories WHERE parentId IS ? AND name = ? AND id IS NOT ?')
        .get(parentId, title, id ?? null)) throw new Error('已有同名分类。');
      if (id) db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(title, id);
      else db.prepare('INSERT INTO categories VALUES (?, ?, ?)').run(randomUUID(), parentId, title);
    },
    removeCategory(id) {
      const category = db.prepare('SELECT parentId FROM categories WHERE id = ?').get(id);
      if (!category) return;
      transaction(() => {
        db.prepare('UPDATE notes SET categoryId = ? WHERE categoryId = ?').run(category.parentId, id);
        db.prepare('UPDATE categories SET parentId = ? WHERE parentId = ?').run(category.parentId, id);
        db.prepare('DELETE FROM categories WHERE id = ?').run(id);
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
