import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../Plugins/', import.meta.url));
const destination = process.argv[2];
if (!destination) throw new Error('Usage: node scripts/stage_notes_plugins.mjs <destination>');

function safeFile(directory, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\\') ||
      relativePath.split('/').some(part => !part || part === '..' || part === '.')) {
    throw new Error(`Invalid plugin package path in ${directory}`);
  }
  const file = resolve(directory, relativePath);
  if (existsSync(file) && !realpathSync(file).startsWith(directory + sep)) {
    throw new Error(`Plugin package path is outside its directory: ${relativePath}`);
  }
  return file;
}

for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = realpathSync(join(root, entry.name));
  const manifestPath = join(directory, 'manifest.json');
  if (!existsSync(manifestPath)) continue;
  const { packageFiles } = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(packageFiles) || packageFiles.length === 0) continue;

  const paths = [...new Set(['manifest.json', ...packageFiles])].map(relativePath => ({
    relativePath, source: safeFile(directory, relativePath),
  }));
  const missing = paths.filter(({ source }) => !existsSync(source));
  if (missing.length) {
    console.warn(`Skipping unbuilt plugin ${entry.name} (${missing.map(item => item.relativePath).join(', ')}).`);
    continue;
  }

  for (const { relativePath, source } of paths) {
    const target = join(destination, entry.name, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, {
      recursive: true,
      filter(file) {
        if (lstatSync(file).isSymbolicLink()) throw new Error(`Symbolic link in plugin package: ${file}`);
        return true;
      },
    });
  }
}
