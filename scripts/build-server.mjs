// Bundles server.ts (plus server/* and the shared src/lib/* modules it imports)
// into a single ESM file for production. npm packages stay external and are
// resolved from node_modules at runtime.
import { build } from 'esbuild';

await build({
  entryPoints: ['server.ts'],
  outfile: 'dist-server/server.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: true,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'info',
});
