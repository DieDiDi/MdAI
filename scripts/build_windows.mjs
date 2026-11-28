import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { editorSource, editorVersion, requireEditor, root, stageDesktop, version } from './stage_desktop.mjs';

const args = new Set(process.argv.slice(2));
const installer = args.has('--installer');
if (installer && !['darwin', 'win32'].includes(process.platform)) {
  throw new Error('Run the NSIS installer build on macOS or Windows.');
}

const upstream = `Yank-Note-win-x64-${editorVersion}.zip`;
const upstreamHash = 'cb5bc122bff6fee200ab3baa41a00849c62cbeca5536113b6df02c2fbdd6fcf8';
const build = path.join(root, 'build');
const cache = path.join(build, 'upstream');
const runtimeZip = path.join(cache, upstream);
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run npm run package:win.');
const run = (file, args, cwd) => execFileSync(file, args, { cwd, stdio: 'inherit' });

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

fs.mkdirSync(cache, { recursive: true });
if (!fs.existsSync(runtimeZip) || await sha256(runtimeZip) !== upstreamHash) {
  const url = `https://github.com/purocean/yn/releases/download/v${editorVersion}/${upstream}`;
  const download = `${runtimeZip}.part`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
    if (!response.ok || !response.body) throw new Error(`Unable to download the Windows runtime (HTTP ${response.status}).`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(download));
    if (await sha256(download) !== upstreamHash) throw new Error('The Windows runtime SHA-256 does not match the official release.');
    fs.rmSync(runtimeZip, { force: true });
    fs.renameSync(download, runtimeZip);
  } finally {
    fs.rmSync(download, { force: true });
  }
}

if (!args.has('--skip-editor-build')) {
  run(process.execPath, [npm, 'run', 'build:fe'], editorSource);
  run(process.execPath, [requireEditor.resolve('typescript/bin/tsc'), '--skipLibCheck', '--esModuleInterop', 'true',
    '--target', 'es2021', '--moduleResolution', 'node', '--module', 'commonjs', 'src/main/pmaster-server.ts', '--outDir', './dist'], editorSource);
  run(process.execPath, ['scripts/copy-assets.js'], editorSource);
}
run(process.execPath, ['build.mjs'], path.join(root, 'Plugins', 'NotesAgent'));

const { path7za } = requireEditor('7zip-bin');
if (process.platform !== 'win32' && path.isAbsolute(path7za)) fs.chmodSync(path7za, 0o755);
const work = fs.mkdtempSync(path.join(build, '.windows-'));
try {
  const unpacked = path.join(work, 'unpacked');
  run(path7za, ['x', '-y', `-o${unpacked}`, runtimeZip], work);
  const candidates = [unpacked, ...fs.readdirSync(unpacked, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => path.join(unpacked, entry.name))];
  const image = candidates.find(directory => fs.existsSync(path.join(directory, 'resources', 'app.asar')));
  if (!image) throw new Error('The runtime ZIP does not contain a Windows Electron application.');
  const resources = path.join(image, 'resources');
  const bundledAssets = path.join(resources, 'app.asar.unpacked');
  fs.accessSync(path.join(bundledAssets, 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg.exe'));
  fs.accessSync(path.join(bundledAssets, 'node_modules', 'node-pty'));
  await stageDesktop(resources, { smoke: args.has('--smoke') });
  renameExecutable(image);
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(image, 'LICENSE.txt'));
  fs.copyFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(image, 'THIRD_PARTY_NOTICES.md'));
  if (args.has('--smoke')) {
    run(process.execPath, [path.join(root, 'scripts', 'smoke_desktop.mjs'), path.join(image, 'MdAI.exe')], root);
  } else {
    const destination = path.join(build, 'MdAI-win-x64');
    const zip = path.join(build, `MdAI-Windows-x64-${version}.zip`);
    const temporaryZip = path.join(work, 'portable.zip');
    const folder = path.join(work, 'MdAI');
    fs.renameSync(image, folder);
    run(path7za, ['a', '-tzip', '-mx=5', temporaryZip, 'MdAI'], work);
    fs.rmSync(zip, { force: true });
    fs.renameSync(temporaryZip, zip);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.renameSync(folder, destination);
    console.log(zip);
    if (installer) packageInstaller(destination, work);
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

function packageInstaller(destination, work) {
  const builder = requireEditor.resolve('electron-builder/out/cli/cli.js');
  const args = ['--win', 'nsis', '--x64', '--prepackaged', destination,
    '--config', path.join(root, 'Desktop', 'electron-builder.json'), '--publish', 'never'];
  if (requireEditor('app-builder-lib/package.json').version !== '26.0.12') {
    run(process.execPath, [builder, ...args], root);
    return;
  }

  // Backport electron-builder #9564. The Windows 7 known-folder workaround
  // can crash the assisted per-user installer on Windows 8 and newer.
  const nsisUtil = requireEditor.resolve('app-builder-lib/out/targets/nsis/nsisUtil.js');
  const templates = path.join(work, 'nsis-templates');
  fs.cpSync(requireEditor(nsisUtil).nsisTemplatesDir, templates, { recursive: true });
  const multiUser = path.join(templates, 'multiUser.nsh');
  const source = fs.readFileSync(multiUser, 'utf8');
  const headers = '!include UAC.nsh';
  const workaround = /^      System::Store S\r?\n[\s\S]+?^      System::Store L/m;
  const existing = source.match(workaround)?.[0];
  if (!source.includes(headers) || !existing?.includes('SHELL32::SHGetKnownFolderPath')) {
    throw new Error('The pinned NSIS template does not match the Windows compatibility backport.');
  }
  const patched = source.replace(headers, `${headers}\n!include WinVer.nsh`).replace(workaround, (block) => [
    '      ${IfNot} ${AtLeastWin8}', block.replace(/^/gm, '  '), '      ${EndIf}',
  ].join('\n'));
  fs.writeFileSync(multiUser, patched);
  const preload = path.join(work, 'nsis-backport.cjs');
  fs.writeFileSync(preload, `require(${JSON.stringify(nsisUtil)}).nsisTemplatesDir = ${JSON.stringify(templates)};\n`);
  run(process.execPath, ['--require', preload, builder, ...args], root);
}

function renameExecutable(directory) {
  const oldPath = path.join(directory, 'Yank Note.exe');
  const newPath = path.join(directory, 'MdAI.exe');
  const { NtExecutable, NtExecutableResource } = requireEditor('pe-library');
  const { Data, Resource } = requireEditor('resedit');
  const exe = NtExecutable.from(fs.readFileSync(oldPath), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(fs.readFileSync(path.join(root, 'Desktop', 'icon.ico')));
  for (const group of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon.icons.map(item => item.data));
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version);
    info.setProductVersion(version);
    for (const language of info.getAvailableLanguages()) {
      info.setStringValues(language, {
        CompanyName: 'MdAI contributors', FileDescription: 'MdAI', InternalName: 'MdAI',
        OriginalFilename: 'MdAI.exe', ProductName: 'MdAI', FileVersion: version, ProductVersion: version,
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  fs.writeFileSync(newPath, Buffer.from(exe.generate()));
  fs.rmSync(oldPath);
}
