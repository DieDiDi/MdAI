import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, stageDesktop } from './stage_desktop.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mdai-desktop-test-'));
try {
  let executable = process.argv[2];
  if (executable === '--mac') {
    const app = path.join(scratch, 'MdAINotesRuntime.app');
    execFileSync('ditto', [path.join(root, 'build', 'MdAINotesRuntime.app'), app]);
    await stageDesktop(path.join(app, 'Contents', 'Resources'), { smoke: true });
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
    executable = path.join(app, 'Contents', 'MacOS', 'Yank Note');
  }
  if (!executable) throw new Error('Pass an Electron smoke executable or --mac to use the prepared macOS runtime.');
  const environment = { ...process.env, MDAI_SMOKE_DIRECTORY: scratch };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.NODE_OPTIONS;
  execFileSync(executable, [`--user-data-dir=${path.join(scratch, 'profile')}`], {
    stdio: 'inherit', timeout: 95000, env: environment,
  });
  const report = fs.readFileSync(path.join(scratch, 'verified.txt'), 'utf8');
  if (report !== process.platform) throw new Error('The desktop smoke test produced a report for the wrong platform.');
  console.log(`Desktop smoke passed on ${report}.`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
