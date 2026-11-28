import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const agentSource = fileURLToPath(new URL('../Sources/NotesContentFeature/CodexPlugin/', import.meta.url));
const requireEditor = createRequire(new URL('../Vendor/YankNote/package.json', import.meta.url));

export async function bundleNotesAgent(mainDirectory, resources) {
  execFileSync(process.execPath, [join(agentSource, 'build-web.mjs'),
    join(mainDirectory, 'newapp3-plugins', 'plugin-codex-sidebar.js')], { stdio: 'inherit' });
  const { build } = requireEditor('esbuild');
  await build({
    stdin: {
      contents: [
        "export { connectAgent, connectCodex, detectAgents } from './runtime.mjs';",
        "export { EditorError } from './editor.mjs';",
        "export { findAgentOption } from './agent-options.mjs';",
        "export { createSkillsStore } from './skills-store.mjs';",
        "export { createPanelSettingsStore, createSafeStorageKeychain } from './panel-settings-store.mjs';",
      ].join(' '),
      resolveDir: join(agentSource, 'src'),
      sourcefile: 'newapp3-codex-runtime.mjs',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: join(mainDirectory, 'newapp3-codex-runtime.cjs'),
  });

  const pluginResources = join(resources, 'CodexSidebar');
  mkdirSync(pluginResources, { recursive: true });
  copyFileSync(join(agentSource, 'original', 'plugin-codex-sidebar.js'), join(pluginResources, 'plugin-codex-sidebar.js'));
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    copyFileSync(join(agentSource, name), join(pluginResources, name));
  }
}
