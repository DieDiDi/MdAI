import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BACKENDS } from '../../Plugins/NotesAgent/vendor/zotero-agent/src/agent/backends.ts';
import workspace from './workspace-flow.cjs';

export function codexBridgeEnvironment(environment, directory) {
  const windows = process.platform === 'win32';
  const cliBin = environment.MDAI_TEST_CODEX_BIN;
  if (!cliBin || !path.isAbsolute(cliBin) || !existsSync(path.join(cliBin, windows ? 'codex.cmd' : 'codex'))) {
    throw new Error('MDAI_TEST_CODEX_BIN must hold the npm-installed Codex CLI.');
  }
  const home = path.join(directory, 'Agent user');
  const codexHome = path.join(home, 'codex');
  const appData = path.join(home, 'AppData', 'Roaming');
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(appData, { recursive: true });
  for (const key of Object.keys(environment)) {
    if (/^(?:PATH$|CODEX_|OPENAI_|NOTES_AGENT_|MDAI_(?:ACP|CODEX)_PATH$)/i.test(key)) delete environment[key];
  }
  const system = windows ? [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot] : ['/usr/bin', '/bin'];
  environment.PATH = [cliBin, path.dirname(process.execPath), ...system].join(path.delimiter);
  environment.CODEX_HOME = codexHome;
  if (windows) {
    environment.USERPROFILE = home;
    environment.APPDATA = appData;
  }

  // Use a local credential marker to exercise the real Codex app server's bundled
  // model catalog without calling the model service or reading another profile.
  writeFileSync(path.join(codexHome, 'config.toml'), [
    'cli_auth_credentials_store = "file"',
    'chatgpt_base_url = "http://127.0.0.1:9/backend-api/"',
    'openai_base_url = "http://127.0.0.1:9/v1"',
    '',
  ].join('\n'));
  const fromCli = createRequire(path.join(cliBin, 'package.json'));
  const packageFile = fromCli.resolve('@openai/codex/package.json');
  const metadata = JSON.parse(readFileSync(packageFile, 'utf8'));
  const cliEntry = path.join(path.dirname(packageFile), metadata.bin.codex);
  execFileSync(process.execPath, [cliEntry, 'login', '--with-api-key'], {
    env: environment, input: 'local-mdai-catalog-only\n', windowsHide: true, timeout: 30_000,
  });
  return environment;
}

export async function exerciseCodexBridge({ directory, shell, pluginPage }) {
  const { pkg, version } = BACKENDS.codex;
  const privatePackage = path.join(directory, 'profile', 'PluginData', 'notes-agent', 'bridges', 'node_modules', pkg);
  await assert.rejects(access(privatePackage), { code: 'ENOENT' });
  await workspace.until('The Notes Agent rail icon did not load', () => shell(`!document.querySelector('#plugin-notes-agent').hidden && !busy`));
  await shell(`document.querySelector('#plugin-notes-agent').click()`);
  const agent = await pluginPage('notes-agent');
  const root = `document.querySelector('#agent-panel')?.shadowRoot`;
  const query = selector => `${root}?.querySelector(${JSON.stringify(selector)})`;
  const missingCard = query('[data-dependency-code="bridge_missing"]');
  const modelPicker = query('.pick--model');
  const codexChoice = query('.mdd__agent[data-id="codex"][aria-checked="true"]');
  const install = query('[data-action="install-bridge"]');
  const ready = query('.stat[data-state="ok"]');
  const pickerError = query('.mdd .menu__note--bad');
  const missing = await workspace.until('A recognized Codex CLI did not show the missing bridge setup card',
    () => agent(`${missingCard}?.textContent.trim()`));
  assert.ok(missing.includes(pkg), 'The setup card should name the npm package.');
  assert.ok(missing.includes(version), 'The setup card should name the required version.');
  await agent(`${modelPicker}.click()`);
  await workspace.until('The real plugin did not select Codex', () => agent(`!!${codexChoice}`));
  await agent(`${codexChoice}.click()`);
  await agent(`${modelPicker}.click()`);
  console.log(`Fresh profile identified ${pkg}@${version} as missing with the existing Codex CLI.`);

  await workspace.until('The plugin did not offer to install the bridge', () => agent(`!!${install} && !${install}.disabled`));
  await agent(`${install}.click()`);
  try {
    await workspace.until('The plugin did not recheck Codex successfully after installation', () => agent(`!!${ready} && !${missingCard}`), 180_000);
    const manifest = JSON.parse(await readFile(path.join(privatePackage, 'package.json'), 'utf8'));
    assert.equal(manifest.name, pkg);
    assert.equal(manifest.version, version);
    const entry = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin['codex-acp'];
    await access(path.join(privatePackage, entry));
    console.log(`Private installation and automatic redetection completed for ${pkg}@${version}.`);

    await agent(`${modelPicker}.click()`);
    const models = await workspace.until('The Codex model catalog did not render', () => agent(`(() => {
      const error = ${pickerError}?.textContent.trim();
      if (error) throw new Error(error);
      const rows = [...(${root}?.querySelectorAll('.mdd__models [role="menuitemradio"] .menu__t') ?? [])]
        .filter(row => row.getClientRects().length).map(row => row.textContent.trim()).filter(Boolean);
      return ${codexChoice}?.dataset.state === 'ok' && rows.length ? rows : null;
    })()`), 70_000);
    console.log(`The actual Codex ACP session displayed ${models.length} model choices: ${models.join(', ')}.`);
  } catch (error) {
    const details = await agent(`${root}?.querySelector('.emptywrap')?.textContent.trim()`).catch(() => undefined);
    throw new Error(details ? `${error.message} Agent view: ${details.slice(0, 1200)}` : error.message, { cause: error });
  }
}
