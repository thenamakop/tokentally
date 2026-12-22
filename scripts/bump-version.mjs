#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const versionFiles = [
  { path: 'package.json', type: 'json' },
  { path: 'packages/core/package.json', type: 'json' },
  { path: 'packages/cli/package.json', type: 'json' },
  { path: 'plugin/package.json', type: 'json' },
  { path: 'plugin/.claude-plugin/plugin.json', type: 'json' },
  { path: 'apps/widget/package.json', type: 'json' },
  { path: 'apps/widget/src-tauri/tauri.conf.json', type: 'json' },
  { path: 'apps/widget/src-tauri/Cargo.toml', type: 'cargo-toml' },
  {
    path: 'apps/widget/src-tauri/Cargo.lock',
    type: 'cargo-lock',
    packageName: 'tokentally-widget',
  },
];

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function readCargoTomlVersion(content) {
  const sec = content.match(/\[package\][\s\S]*?(?=\n\[|$)/);
  if (!sec) return null;
  const m = sec[0].match(/^version\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

function writeCargoTomlVersion(content, version) {
  return content.replace(/(\[package\][\s\S]*?)(^version\s*=\s*")([^"]+)(")/m, `$1$2${version}$4`);
}

function readCargoLockVersion(content, pkgName) {
  const re = new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${pkgName}"\\r?\\nversion = "([^"]+)"`);
  const m = content.match(re);
  return m ? m[1] : null;
}

function writeCargoLockVersion(content, pkgName, version) {
  const re = new RegExp(
    `(\\[\\[package\\]\\]\\r?\\nname = "${pkgName}"\\r?\\nversion = ")([^"]+)(")`
  );
  return content.replace(re, `$1${version}$3`);
}

function readVersion(file) {
  const fullPath = path.join(rootDir, file.path);
  const content = fs.readFileSync(fullPath, 'utf8');
  if (file.type === 'json') return JSON.parse(content).version ?? null;
  if (file.type === 'cargo-toml') return readCargoTomlVersion(content);
  if (file.type === 'cargo-lock') return readCargoLockVersion(content, file.packageName);
  return null;
}

function writeVersion(file, version) {
  const fullPath = path.join(rootDir, file.path);
  const content = fs.readFileSync(fullPath, 'utf8');
  let next = content;
  if (file.type === 'json') {
    // only the top-level version line: rewriting the whole file would undo Biome's formatting
    next = content.replace(/^( {2}"version": ")[^"]+(")/m, `$1${version}$2`);
  } else if (file.type === 'cargo-toml') {
    next = writeCargoTomlVersion(content, version);
  } else if (file.type === 'cargo-lock') {
    next = writeCargoLockVersion(content, file.packageName, version);
  }
  fs.writeFileSync(fullPath, next, 'utf8');
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const tagIdx = args.indexOf('--tag');
  const tagArg = tagIdx !== -1 ? args[tagIdx + 1] : null;
  const expectedTag = tagArg ? tagArg.replace(/^v/, '') : null;
  const bumpArg = args.find((a, i) => !a.startsWith('--') && (tagIdx === -1 || i !== tagIdx + 1));

  if (checkOnly) {
    console.log('Checking version consistency...');
    const seen = new Map();
    let ok = true;

    for (const file of versionFiles) {
      let ver = null;
      try {
        ver = readVersion(file);
      } catch (err) {
        console.error(`ERROR: Failed reading ${file.path}: ${err.message}`);
        ok = false;
        continue;
      }
      if (!ver || !SEMVER_RE.test(ver)) {
        console.error(`ERROR: Missing or invalid version in ${file.path}: ${ver}`);
        ok = false;
        continue;
      }
      console.log(`  ${file.path}: ${ver}`);
      const list = seen.get(ver) ?? [];
      list.push(file.path);
      seen.set(ver, list);
    }

    if (!ok || seen.size !== 1) {
      console.error('\nERROR: Version consistency check failed.');
      for (const [ver, files] of seen.entries()) {
        console.error(`  ${ver}: ${files.join(', ')}`);
      }
      process.exit(1);
    }

    const version = seen.keys().next().value;
    if (expectedTag && version !== expectedTag) {
      console.error(
        `\nERROR: Tag version (${expectedTag}) does not match repo version (${version}).`
      );
      process.exit(1);
    }

    console.log(`\nAll ${versionFiles.length} version files match: ${version}`);
    return;
  }

  if (!bumpArg || !SEMVER_RE.test(bumpArg)) {
    console.error('Usage: node scripts/bump-version.mjs <X.Y.Z>');
    console.error('       node scripts/bump-version.mjs --check [--tag vX.Y.Z]');
    process.exit(1);
  }

  console.log(`Bumping all ${versionFiles.length} files to ${bumpArg}...`);
  for (const file of versionFiles) {
    writeVersion(file, bumpArg);
    console.log(`  Updated ${file.path}`);
  }
  console.log('Done.');
}

main();
