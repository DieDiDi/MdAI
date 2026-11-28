import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { finished } from 'node:stream/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'Vendor/YankNote');
const runtime = process.env.YANK_NOTE_RUNTIME || '/Applications/Yank Note.app';
const output = path.join(root, 'build/MdAINotesRuntime.app');
const codex = path.join(root, 'Sources/NotesContentFeature/CodexPlugin');
const requireSource = createRequire(path.join(source, 'package.json'));
const asar = requireSource('@electron/asar');
if (!fs.existsSync(path.join(runtime, 'Contents/Resources/app.asar'))) {
  throw new Error('Set YANK_NOTE_RUNTIME to an installed Yank Note 3.93.1 app to supply Electron and native dependencies.');
}
const sourceVersion = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')).version;
const runtimeVersion = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(runtime, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
if (sourceVersion !== runtimeVersion) throw new Error(`Yank Note source ${sourceVersion} does not match runtime ${runtimeVersion}`);
execFileSync('npm', ['run', 'build:fe'], { cwd: source, stdio: 'inherit' });
execFileSync(path.join(source, 'node_modules/.bin/tsc'), [
  '--skipLibCheck', '--esModuleInterop', 'true', '--target', 'es2021',
  '--moduleResolution', 'node', '--module', 'commonjs', 'src/main/pmaster-server.ts', '--outDir', './dist'
], { cwd: source, stdio: 'inherit' });
execFileSync('node', ['scripts/copy-assets.js'], { cwd: source, stdio: 'inherit' });
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mdai-notes-'));
try {
  const app = path.join(staging, 'MdAINotesRuntime.app');
  execFileSync('ditto', [runtime, app]);
  const resources = path.join(app, 'Contents/Resources');
  const archive = path.join(resources, 'app.asar');
  const unpacked = path.join(staging, 'application');
  asar.extractAll(archive, unpacked);
  fs.rmSync(path.join(unpacked, 'dist'), { recursive: true, force: true });
  fs.cpSync(path.join(source, 'dist'), path.join(unpacked, 'dist'), { recursive: true });
  const main = path.join(unpacked, 'dist/main');
  execFileSync(process.execPath, [path.join(codex, 'build-web.mjs'),
    path.join(main, 'newapp3-plugins/plugin-codex-sidebar.js')], { stdio: 'inherit' });
  const { build } = requireSource('esbuild');
  await build({
    stdin: {
      contents: [
        "export { connectAgent, connectCodex, detectAgents } from './runtime.mjs';",
        "export { EditorError } from './editor.mjs';",
        "export { findAgentOption } from './agent-options.mjs';",
        "export { createSkillsStore } from './skills-store.mjs';",
        "export { createPanelSettingsStore } from './panel-settings-store.mjs';",
      ].join(' '),
      resolveDir: path.join(codex, 'src'),
      sourcefile: 'newapp3-codex-runtime.mjs',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: path.join(main, 'newapp3-codex-runtime.cjs'),
  });
  const keychainHelper = path.join(app, 'Contents/MacOS/MdAIAgentKeychain');
  const sdk = process.env.SDKROOT || execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();
  execFileSync('xcrun', ['swiftc', '-sdk', sdk, '-O', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`,
    '-module-cache-path', path.join(staging, 'swift-cache'), '-framework', 'Security',
    path.join(root, 'scripts/agent-keychain.swift'), '-o', keychainHelper], { stdio: 'inherit' });
  execFileSync('codesign', ['--force', '--sign', '-', '--identifier', 'com.vibecoding.projectmanage.MdAI.AgentKeychain', keychainHelper], { stdio: 'inherit' });
  const metadataPath = path.join(unpacked, 'package.json');
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  metadata.name = 'mdai-notes';
  metadata.productName = 'MdAI Notes';
  metadata.main = 'dist/main/pmaster-server.js';
  fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
  fs.copyFileSync(path.join(source, 'LICENSE'), path.join(resources, 'Yank-Note-LICENSE'));
  const pluginResources = path.join(resources, 'CodexSidebar');
  fs.mkdirSync(pluginResources);
  fs.copyFileSync(path.join(codex, 'original/plugin-codex-sidebar.js'), path.join(pluginResources, 'plugin-codex-sidebar.js'));
  fs.copyFileSync(path.join(codex, 'LICENSE'), path.join(pluginResources, 'LICENSE'));
  fs.copyFileSync(path.join(codex, 'THIRD_PARTY_NOTICES.md'), path.join(pluginResources, 'THIRD_PARTY_NOTICES.md'));
  const extensions = [...fs.readFileSync(path.join(source, 'src/renderer/others/file-extensions.ts'), 'utf8')
    .matchAll(/^\s*'(\.[^']+)',?$/gm)].map(match => match[1]);
  extensions.push('.md', '.markdown', '.mdx', '.c.md');
  // The upstream image viewer and media player select documents by MIME type.
  const mime = requireSource('mime');
  for (const [extension, type] of Object.entries(mime._types)) {
    if (/^(image|audio|video)\//.test(type)) extensions.push('.' + extension);
  }
  fs.writeFileSync(path.join(resources, 'SupportedExtensions.json'), JSON.stringify([...new Set(extensions)]));
  fs.rmSync(archive);
  fs.rmSync(archive + '.unpacked', { recursive: true, force: true });
  const archiveOutput = await asar.createPackageWithOptions(unpacked, archive, {
    unpack: '**/*.node',
    unpackDir: '{bin,help,dist/main/resources,node_modules/fsevents,node_modules/node-pty,node_modules/@vscode/ripgrep}'
  });
  await finished(archiveOutput, { cleanup: true });
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIdentifier com.vibecoding.projectmanage.MdAI.NotesRuntime', path.join(app, 'Contents/Info.plist')]);
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Add :LSUIElement bool true', path.join(app, 'Contents/Info.plist')]);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(output, { recursive: true, force: true });
  fs.renameSync(app, output);
  console.log(output);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
