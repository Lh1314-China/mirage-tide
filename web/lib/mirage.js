/**
 * 浏览器版主流程 —— 对应 src/index.js。
 *
 * 和桌面版的关键差异：
 *   1. 全程异步（WebCrypto 的 PBKDF2 / HMAC 都是 Promise）
 *   2. rng 工厂要预派生：transforms 内部同步调 makeRng(tag)，
 *      而浏览器的 sha256 是异步的 → 先算好 A/B/C/D 四个种子，再同步返回
 *   3. 输入是 Blob/File，输出是 Uint8Array(PNG)
 */

import { forward, inverse, LEVELS } from './core/transforms.js';
import { Xoshiro128 } from './core/prng.js';
import { sha256 } from './crypto.js';
import { deriveSeed, newSalt, newRandomSeed, PBKDF2_ITERATIONS, SALT_BYTES, SEED_BYTES, toHex, fromHex } from './kdf.js';
import { buildMeta, parseMeta, computeSizeCheck, META_KEYWORD, META_VERSION } from './meta.js';
import { decodeImage, encodePng, readTextChunks } from './png.js';

const BLOCK_SIZE = 16;
const TRANSFORM_TAGS = ['A', 'B', 'C', 'D'];

const textEnc = new TextEncoder();

/** 按档位算补边后的像素数（和桌面版 paddedPixels 一致） */
export function paddedPixels(w, h, level) {
  switch (level) {
    case 'L1': return w * h;
    case 'L2':
    case 'L5': {
      const N = Math.max(w, h);
      return N * N;
    }
    case 'L3':
    case 'L4': {
      const cw = Math.ceil(w / BLOCK_SIZE) * BLOCK_SIZE;
      const ch = Math.ceil(h / BLOCK_SIZE) * BLOCK_SIZE;
      return cw * ch;
    }
    default: throw new Error(`非法档位：${level}`);
  }
}

const MAX_PIXELS = 50_000_000;

function assertPixelBudget(w, h, level, maxPixels = MAX_PIXELS) {
  const pixels = paddedPixels(w, h, level);
  if (pixels > maxPixels) {
    const fmt = (px) => (px >= 1e6 ? `${(px / 1e6).toFixed(1)}M` : `${px}`);
    const mb = Math.round((pixels * 4 * 5) / 1024 / 1024);
    // 2026-12-09 砚审 P2-3.1：只有 L2–L5 会补边，L1 是逐像素置换、不补边。
    // 旧文案对 L1 也说「会补边」，而用户恰恰已经在用 L1。
    const note = level === 'L1' ? '' : `，${level} 档会补边`;
    throw new Error(
      `图太大：${fmt(pixels)} 像素（原图 ${w}×${h}${note}），超过上限 ${fmt(maxPixels)}。` +
      `约需 ${mb}MB 内存，手机上请先缩小。`
    );
  }
}

/** 预派生四个 tag 的种子，返回同步的 makeRng */
async function buildRngFactory(seed) {
  const seeds = {};
  for (const tag of TRANSFORM_TAGS) {
    const payload = new Uint8Array(seed.length + 1 + textEnc.encode(tag).length);
    payload.set(seed, 0);
    payload[seed.length] = '|'.charCodeAt(0);
    payload.set(textEnc.encode(tag), seed.length + 1);
    const h = await sha256(payload);
    seeds[tag] = h.subarray(0, 16);
  }
  return (tag) => {
    const s = seeds[tag];
    if (!s) throw new Error(`未知的 rng tag: ${tag}`);
    return new Xoshiro128(s);
  };
}

/**
 * 混淆。
 * @param {{file: Blob, level: string, password?: string, keyMode?: 'embedded'|'file'}} opts
 */
export async function obfuscate({ file, level, password, keyMode = 'embedded' }) {
  if (!LEVELS.includes(level)) throw new Error(`非法档位：${level}`);
  if (!['embedded', 'file'].includes(keyMode)) throw new Error(`非法 keyMode：${keyMode}`);

  const img = await decodeImage(file);
  assertPixelBudget(img.width, img.height, level);

  const usePassword = typeof password === 'string' && password.length > 0;
  const origW = img.width;
  const origH = img.height;

  let seed, meta;
  if (usePassword) {
    const salt = newSalt();
    const d = await deriveSeed(password, salt);
    seed = d.seed;
    meta = buildMeta({
      level, origW, origH,
      salt, check: d.check,
      seedMode: 'password',
      iterations: PBKDF2_ITERATIONS,
      blockSize: BLOCK_SIZE,
      sizeCheck: await computeSizeCheck(seed, level, origW, origH, BLOCK_SIZE),
    });
  } else {
    seed = newRandomSeed();
    meta = buildMeta({
      level, origW, origH,
      seed,                     // ← 必须带上：random 模式把种子本身写进元数据
      seedMode: 'random',
      blockSize: BLOCK_SIZE,
      sizeCheck: await computeSizeCheck(seed, level, origW, origH, BLOCK_SIZE),
    });
  }

  const makeRng = await buildRngFactory(seed);
  const out = forward(img, level, makeRng, { origW, origH, blockSize: BLOCK_SIZE });

  // 组装 PNG（embedded 模式把元数据写进去）
  const textMap = keyMode === 'embedded' ? { [META_KEYWORD]: JSON.stringify(meta) } : null;
  const png = await encodePng(out.width, out.height, out.data, textMap);

  return {
    png,
    meta,
    width: out.width,
    height: out.height,
    origW,
    origH,
    level,
    seedMode: meta.seedMode,
    keyMode,
  };
}

/**
 * 还原。
 * @param {{file: Blob, password?: string, meta?: object}} opts
 */
export async function deobfuscate({ file, password, meta: metaOverride }) {
  // 读 PNG 里的元数据；meta override 用于 .key 文件模式
  const bytes = new Uint8Array(await file.arrayBuffer());
  let meta = metaOverride;

  if (!meta) {
    const texts = readTextChunks(bytes);
    const raw = texts[META_KEYWORD];
    if (!raw) {
      throw new Error('这张图里没有 mirage 元数据（可能是普通图片，或用了 .key 文件模式）');
    }
    meta = parseMeta(raw);
  } else {
    meta = parseMeta(meta);
  }

  // 还原种子
  let seed;
  if (meta.seedMode === 'password') {
    if (!password) throw new Error('这张图是密码模式生成的，需要输入密码');
    const salt = fromHex(meta.salt);
    if (salt.length !== SALT_BYTES) throw new Error('元数据里的盐长度不对');
    const d = await deriveSeed(password, salt);
    seed = d.seed;
    const expect = toHex(d.check);
    if (expect !== meta.check) throw new Error('密码错误（校验值对不上）');
  } else {
    seed = fromHex(meta.seed);
    if (seed.length !== SEED_BYTES) throw new Error('元数据里的种子长度不对');
  }

  // sizeCheck 校验（防止宽高/档位被改）
  const expectCheck = await computeSizeCheck(seed, meta.level, meta.origW, meta.origH, meta.blockSize);
  if (expectCheck !== meta.sizeCheck) {
    throw new Error('sizeCheck 对不上：元数据可能被改过，或者拿错了 .key 文件');
  }

  const img = await decodeImage(file);
  // 尺寸自洽
  const expect = paddedPixels(meta.origW, meta.origH, meta.level);
  if (img.width * img.height !== expect) {
    throw new Error(`尺寸对不上：元数据说应该是 ${expect} 像素，实际是 ${img.width}×${img.height}`);
  }

  const makeRng = await buildRngFactory(seed);
  const out = inverse(img, meta.level, makeRng, {
    origW: meta.origW,
    origH: meta.origH,
    blockSize: meta.blockSize,
  });

  const png = await encodePng(out.width, out.height, out.data, null);
  return {
    png,
    width: out.width,
    height: out.height,
    level: meta.level,
    seedMode: meta.seedMode,
  };
}

/** 只读元数据（不解像素） */
export async function info(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const texts = readTextChunks(bytes);
  const raw = texts[META_KEYWORD];
  if (!raw) return null;
  return parseMeta(raw);
}

export { LEVELS, META_VERSION };
