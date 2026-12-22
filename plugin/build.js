import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isCheck = process.argv.includes('--check');
const outfile = path.join(__dirname, 'hooks/register.js');

const config = {
  // Path comments in the bundle are relative to this, so pin it to the repo root:
  // the bundle is then identical whether built from the root or from plugin/.
  absWorkingDir: path.resolve(__dirname, '..'),
  entryPoints: [path.join(__dirname, 'hooks/register.tsx')],
  bundle: true,
  outfile,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  external: ['claude-code'],
  // The mod runtime has no React: JSX compiles to its globals `h` and `Fragment` (classic runtime).
  jsx: 'transform',
  jsxFactory: 'h',
  jsxFragment: 'Fragment',
  minify: false,
  write: !isCheck,
};

if (isCheck) {
  const result = await esbuild.build(config);
  const built = result.outputFiles?.[0]?.text ?? '';
  let existing = '';
  try {
    existing = readFileSync(outfile, 'utf8');
  } catch {
    console.error(`Missing built bundle: ${outfile}`);
    process.exit(1);
  }
  const norm = (s) => s.replace(/\r\n/g, '\n');
  if (norm(built) !== norm(existing)) {
    console.error(
      'plugin/hooks/register.js is out of date. Run: pnpm --filter tokentally-plugin build'
    );
    process.exit(1);
  }
  console.log('plugin/hooks/register.js is up to date.');
} else {
  const result = await esbuild.build({ ...config, write: false });
  const text = result.outputFiles?.[0]?.text ?? '';
  writeFileSync(outfile, text, 'utf8');
}
