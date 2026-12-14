import { build } from 'esbuild'

await build({
  entryPoints: {
    restate: 'server/workflows/entry.ts',
    migrate: 'server/infra/db/migrate.ts',
  },
  outdir: 'dist/server',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  outExtension: { '.js': '.mjs' },
})
