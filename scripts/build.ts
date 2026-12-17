// Bundles the CLI and its runtime dependencies (Ink, React, meow) into a single
// dist/cli.js. Shipping them inside the bundle means a global install has no
// dependencies to resolve, so another global CLI pinned to an older React can
// never be linked into our Ink (the `useEffectEvent` crash under pnpm -g).
import { rmSync } from 'node:fs'
import { build } from 'esbuild'

rmSync('dist', { recursive: true, force: true })

await build({
  entryPoints: ['src/cli.tsx'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  jsx: 'automatic',
  sourcemap: true,
  legalComments: 'linked',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      // Ink loads its devtools bridge only when DEV=true. Its module imports
      // react-devtools-core statically, so stub it rather than ship it.
      name: 'stub-react-devtools',
      setup(builder) {
        builder.onResolve({ filter: /^react-devtools-core$/ }, () => ({
          path: 'react-devtools-core',
          namespace: 'stub',
        }))
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents:
            'export default { initialize() {}, connectToDevTools() {} }',
        }))
      },
    },
  ],
  banner: {
    js: [
      '#!/usr/bin/env node',
      // Bundled CommonJS (React) calls require() for Node builtins.
      "import { createRequire as __lbCreateRequire } from 'node:module'",
      'const require = __lbCreateRequire(import.meta.url)',
    ].join('\n'),
  },
})
