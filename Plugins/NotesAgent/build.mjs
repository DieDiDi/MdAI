import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dependencyDirectory = process.env.NOTES_AGENT_NODE_MODULES;
const searchPaths = dependencyDirectory ? [resolve(dependencyDirectory)] : [];
const require = createRequire(import.meta.url);
const { build } = require(require.resolve('esbuild', searchPaths.length ? { paths: searchPaths } : undefined));

await build({
  absWorkingDir: root,
  entryPoints: ['web/entry.ts'],
  outfile: 'dist/bundle.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'safari17',
  nodePaths: searchPaths,
  define: { __TEST_HOOKS__: 'false' },
  minify: true,
});
