import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, stageDesktop } from './stage_desktop.mjs';
import { testRelease } from '../Desktop/test/release-debugger.mjs';
import workspaceFlows from '../Desktop/test/workspace-flow.cjs';
import { codexBridgeEnvironment, exerciseCodexBridge } from '../Desktop/test/codex-bridge.mjs';

function configureWorkspaceFixture(environment, scratch) {
  const scriptSettings = path.join(scratch, 'profile', 'PluginData', 'notes-scripts');
  fs.mkdirSync(scriptSettings, { recursive: true });
  fs.writeFileSync(path.join(scriptSettings, 'host-settings.json'), JSON.stringify({ directory: fs.realpathSync(scratch) }));
  const bin = path.join(scratch, 'Agent test bin');
  fs.mkdirSync(bin);
  const fixture = path.join(bin, 'fake-agent.cjs');
  fs.copyFileSync(path.join(root, 'Desktop', 'test', 'fake-agent.cjs'), fixture);
  for (const name of ['codex', 'codex-acp']) {
    if (process.platform === 'win32') {
      // Use the same relative script target form as an npm-generated .cmd launcher.
      fs.writeFileSync(path.join(bin, name + '.cmd'), '@echo off\r\nset "dp0=%~dp0"\r\nnode "%dp0%\\fake-agent.cjs" %*\r\n');
    } else {
      const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    }
  }
  delete environment.MDAI_CODEX_PATH;
  delete environment.MDAI_ACP_PATH;
  delete environment.NOTES_AGENT_CODEX_PATH;
  delete environment.NOTES_AGENT_CODEX_ACP;
  const pathKey = Object.keys(environment).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  environment[pathKey] = [bin, path.dirname(process.execPath), environment[pathKey] ?? ''].join(path.delimiter);
}

// Windows can return an 8.3 alias for TEMP. Use its long path in both processes.
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mdai-desktop-test-')));
try {
  let executable = process.argv[2];
  const release = process.argv.includes('--release');
  const codexBridge = process.argv.includes('--codex-bridge');
  if (codexBridge && !release) throw new Error('The Codex bridge test requires the packaged release executable.');
  if (executable === '--mac') {
    const app = path.join(scratch, 'MdAINotesRuntime.app');
    execFileSync('ditto', [path.join(root, 'build', 'MdAINotesRuntime.app'), app]);
    await stageDesktop(path.join(app, 'Contents', 'Resources'), { smoke: !release });
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
    executable = path.join(app, 'Contents', 'MacOS', 'Yank Note');
  }
  if (!executable) throw new Error('Pass an Electron smoke executable or --mac to use the prepared macOS runtime.');
  const environment = { ...process.env, MDAI_SMOKE_DIRECTORY: scratch };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.NODE_OPTIONS;
  if (codexBridge) codexBridgeEnvironment(environment, scratch);
  else configureWorkspaceFixture(environment, scratch);
  if (release) {
    await testRelease(executable, scratch, environment, codexBridge ? { exercise: exerciseCodexBridge, checkAgentFixture: false } : undefined);
    if (!codexBridge) {
      const fixture = path.join(scratch, 'portable-flow');
      const workspace = path.join(fixture, 'Workspace');
      const profile = path.join(fixture, 'profile');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(profile);
      fs.writeFileSync(path.join(profile, 'workspace.json'), JSON.stringify(workspace));
      await testRelease(executable, fixture, environment, {
        exercise: workspaceFlows.exerciseDirectory, checkAgentFixture: false,
      });
      const copied = path.join(fixture, 'MovedWorkspace');
      const fresh = path.join(scratch, 'fresh-flow');
      fs.cpSync(workspace, copied, { recursive: true });
      fs.mkdirSync(path.join(fresh, 'profile'), { recursive: true });
      fs.writeFileSync(path.join(fresh, 'profile', 'workspace.json'), JSON.stringify(copied));
      await testRelease(executable, fresh, environment, {
        checkAgentFixture: false,
        exercise: async ({ shell }) => {
          const state = await shell("window.workspace.command('snapshot')");
          const note = state.notes.find(note => note.name === '周会.md');
          if (!note || path.dirname(note.path) !== copied ||
              state.categories.find(item => item.id === note.categoryId)?.name !== '资料') {
            throw new Error('The copied directory did not restore the edited note and its category.');
          }
          await shell(`window.workspace.command('open-note', ${JSON.stringify(note.id)})`);
        },
      });
    }
  } else {
    execFileSync(executable, [`--user-data-dir=${path.join(scratch, 'profile')}`], {
      stdio: 'inherit', timeout: 120_000, env: environment,
    });
    const report = fs.readFileSync(path.join(scratch, 'verified.txt'), 'utf8');
    if (report !== process.platform) throw new Error('The desktop smoke test produced a report for the wrong platform.');
  }
  console.log(`Desktop smoke passed on ${process.platform}${release ? ' using the release executable' : ''}.`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
