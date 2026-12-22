import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const distDir = path.join(__dirname, 'dist');
// npm packs all of dist/, so leftovers from an older build would be published
rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(__dirname, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(distDir, 'index.js'),
  define: {
    __TOKENTALLY_VERSION__: JSON.stringify(pkg.version),
  },
  minify: false,
  sourcemap: false,
});

copyFileSync(path.join(__dirname, '..', 'core', 'prices.json'), path.join(distDir, 'prices.json'));
