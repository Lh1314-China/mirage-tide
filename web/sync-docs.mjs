/**
 * 把 web/ 的运行时文件同步到 docs/ —— 因为 GitHub Pages 的发布源是 main /docs。
 *
 * 背景：2026-12-09 才发现站点真正吃的是 docs/，web/ 改完不跑这一步，
 * 线上永远是旧的（这次砚审 P1 的修复就差点没上线）。
 *
 * 跑法：node web/sync-docs.mjs
 * 之后 git add docs && commit。
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'docs');

const MAP = [
  ['web/index.html', 'docs/index.html'],
  ['web/app.js', 'docs/app.js'],
  ['web/style.css', 'docs/style.css'],
  ['web/manifest.json', 'docs/manifest.json'],
  ['web/sw.js', 'docs/sw.js'],
  ['web/lib/png.js', 'docs/lib/png.js'],
  ['web/lib/mirage.js', 'docs/lib/mirage.js'],
  ['web/lib/crypto.js', 'docs/lib/crypto.js'],
  ['web/lib/kdf.js', 'docs/lib/kdf.js'],
  ['web/lib/meta.js', 'docs/lib/meta.js'],
  ['web/lib/core/prng.js', 'docs/lib/core/prng.js'],
  ['web/lib/core/transforms.js', 'docs/lib/core/transforms.js'],
  ['web/dist/mirage-tide.html', 'docs/mirage-tide.html'],
  ['web/assets/icon-512.png', 'docs/assets/icon-512.png'],
];

let copied = 0;
let missing = 0;
for (const [from, to] of MAP) {
  const src = join(root, from);
  const dst = join(root, to);
  if (!existsSync(src)) {
    console.error('missing source:', from);
    missing += 1;
    continue;
  }
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  copied += 1;
}

console.log(`synced ${copied}/${MAP.length} files -> ${out}`);
if (missing) {
  console.error('some sources were missing; docs/ may be inconsistent');
  process.exit(1);
}
