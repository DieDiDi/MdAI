import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const requireFromYankNote = createRequire(resolve(here, '../../../Vendor/YankNote/package.json'))
const { build } = requireFromYankNote('esbuild')
const [output, ...extra] = process.argv.slice(2)
if (!output || extra.length) throw new Error('Usage: node build-web.mjs <output/plugin-codex-sidebar.js>')

await build({
  entryPoints: [join(here, 'src/plugin.mjs')],
  outfile: resolve(output),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'safari17',
  loader: { '.css': 'text' },
  charset: 'utf8',
  legalComments: 'inline',
  banner: { js: '/* AGPL-3.0-or-later · MdAI notes Agent sidebar. */' },
  plugins: [{
    name: 'newapp3-browser-platform',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/(runtime|editor-platform)\.mjs$/ }, args => ({
        path: join(here, 'src', 'browser-' + args.path.slice(2)),
      }))
    },
  }],
})
