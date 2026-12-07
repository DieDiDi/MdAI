import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { finished } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const editorSource = path.join(root, 'Vendor', 'YankNote');
export const requireEditor = createRequire(path.join(editorSource, 'package.json'));
export const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
export const editorVersion = JSON.parse(fs.readFileSync(path.join(editorSource, 'package.json'), 'utf8')).version;

export async function stageDesktop(resources, { smoke = false } = {}) {
  const asar = requireEditor('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdai-desktop-'));
  try {
    asar.extractAll(archive, temp);
    const dist = path.join(temp, 'dist');
    fs.rmSync(dist, { recursive: true, force: true });
    fs.cpSync(path.join(editorSource, 'dist'), dist, { recursive: true });
    const desktop = path.join(dist, 'main', 'desktop');
    fs.mkdirSync(desktop);
    for (const name of ['main.cjs', 'library.cjs', 'workspace-library.cjs', 'preload.cjs', 'editor-preload.cjs', 'plugin-editor.cjs', 'plugin-host.cjs', 'plugin-preload.cjs', 'renderer']) {
      fs.cpSync(path.join(root, 'Desktop', name), path.join(desktop, name), { recursive: true });
    }
    const attachmentParser = 'Sources/NotesManagerFeature/markdown-attachments.js';
    fs.cpSync(path.join(root, attachmentParser), path.join(desktop, '..', attachmentParser));
    fs.copyFileSync(path.join(root, 'Resources', 'AppIcon.png'), path.join(desktop, 'renderer', 'icon.png'));
    const plugins = path.join(resources, 'Plugins');
    execFileSync(process.execPath, [path.join(root, 'scripts', 'stage_notes_plugins.mjs'), plugins], { stdio: 'inherit' });
    fs.accessSync(path.join(plugins, 'NotesAgent', 'dist', 'bundle.js'));
    fs.accessSync(path.join(plugins, 'NotesScripts', 'index.html'));
    for (const [sourceName, output] of [
      ['vendor/zotero-agent/logo.svg', 'notes-agent.svg'], ['web/rail-icon-dark.svg', 'notes-agent-dark.svg'],
    ]) {
      fs.copyFileSync(path.join(plugins, 'NotesAgent', sourceName), path.join(desktop, 'renderer', output));
    }
    if (smoke) {
      for (const name of ['smoke.cjs', 'workspace-flow.cjs']) {
        fs.copyFileSync(path.join(root, 'Desktop', 'test', name), path.join(desktop, name));
      }
    }
    const manifestPath = path.join(temp, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.version !== editorVersion) throw new Error(`Expected Yank Note ${editorVersion}, found ${manifest.version}`);
    Object.assign(manifest, {
      name: 'mdai', productName: 'MdAI', version, description: 'Local Markdown notebook',
      main: `dist/main/desktop/${smoke ? 'smoke' : 'main'}.cjs`, license: 'AGPL-3.0-or-later',
    });
    delete manifest.author;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    fs.rmSync(archive);
    fs.rmSync(`${archive}.unpacked`, { recursive: true, force: true });
    const archiveOutput = await asar.createPackageWithOptions(temp, archive, {
      unpack: '**/*.node',
      unpackDir: '{bin,help,dist/main/resources,node_modules/fsevents,node_modules/node-pty,node_modules/@vscode/ripgrep}',
    });
    // ASAR returns after ending the stream, before Windows releases the file handle.
    await finished(archiveOutput, { cleanup: true });
    fs.rmSync(path.join(resources, 'app-update.yml'), { force: true });
    fs.copyFileSync(path.join(root, 'LICENSE'), path.join(resources, 'MdAI-LICENSE.txt'));
    fs.copyFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(resources, 'THIRD_PARTY_NOTICES.md'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
