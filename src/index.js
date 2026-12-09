/**
 * mirage-tide 主 API —— 混淆 / 解混淆 / 查看信息
 *
 * 设计要点：
 *   1. 全流程离线，不发任何网络请求
 *   2. 输出统一 PNG（JPEG 有损，存了就没法还原）
 *   3. 元数据两种模式：嵌入 PNG tEXt（默认）或独立 .key 文件
 */

import { Xoshiro128 } from './core/prng.js';
import { forward, inverse, LEVELS } from './core/transforms.js';
import { sha256 } from './crypto-util.js';
import { decodeImage, encodePng } from './png-io.js';
import {
  buildMeta,
  parseMeta,
  extractMetaFromText,
  computeSizeCheck,
  META_KEYWORD,
} from './meta.js';
import {
  deriveSeed,
  newSalt,
  newRandomSeed,
  toHex,
  fromHex,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
} from './kdf.js';

export { LEVELS };

const BLOCK_SIZE = 16;

/**
 * 像素上限（砚审 P1-5）
 *
 * 实测内存：4000×3000 峰值 435MB、6000×4500 峰值 901MB、8000×6000 峰值 1518MB。
 * 补边后单张缓冲 = max(w,h)² × 4，L5 同时在飞 4-5 份。
 * 5000 万像素约 1.5GB 峰值，是普通机器能接受的边界。
 */
const MAX_PIXELS = 50_000_000;

/**
 * 按档位算「补边后会占多少像素」。
 *
 * 为什么必须按补边后算（砚审复审 3.1）：
 *   原来按原图 w*h 判预算，但 L2/L5 会把图补成 max(w,h)²——
 *   8000×6000（48M）能通过 obfuscate，产出 8000×8000（64M），
 *   然后 deobfuscate 按混淆图 64M 判，直接拒绝。
 *   结果是「自己混淆出来的图，自己还原不了」。
 */
function paddedPixels(w, h, level, blockSize = BLOCK_SIZE) {
  switch (level) {
    case 'L1':
      return w * h;
    case 'L2':
    case 'L5': {
      const N = Math.max(w, h);
      return N * N;
    }
    case 'L3':
    case 'L4': {
      const bs = blockSize || BLOCK_SIZE;
      return Math.ceil(w / bs) * bs * (Math.ceil(h / bs) * bs);
    }
    default:
      return w * h;
  }
}

/**
 * @param {string} [level] 档位；不传则按原图尺寸判（deobfuscate 的场景——传入的已经是混淆图）
 * @param {number} [maxPixels] 像素上限，默认 MAX_PIXELS；可用 --max-pixels 覆盖
 */
function assertPixelBudget(w, h, level, maxPixels = MAX_PIXELS) {
  const pixels = level ? paddedPixels(w, h, level) : w * h;
  if (pixels > maxPixels) {
    const fmt = (px) => (px >= 1e6 ? `${(px / 1e6).toFixed(1)}M` : `${px}`);
    const mb = (pixels * 4 * 5 / 1024 / 1024).toFixed(0);
    // L1 本来就不补边，文案里不能再说「补边后」和「改用 L1」（用户已经在用 L1）
    const where = level && level !== 'L1' ? `补边后 ${fmt(pixels)}` : `${w}×${h}`;
    const origNote = level && level !== 'L1' && pixels !== w * h
      ? `（原图 ${w}×${h}，${level} 档会补边）` : '';
    const advice = level === 'L1'
      ? '请先缩小图片。'
      : '请先缩小，或改用不补边的 L1。';
    throw new Error(
      `图片太大：${where} 像素${origNote}，超过上限 ${fmt(maxPixels)}。` +
      `处理时约需 ${mb}MB 内存。${advice}`
    );
  }
}

/**
 * 每个变换步骤用独立的 rng 实例，tag 区分。
 * 这样 A/B/C/D 的随机流互不干扰，正逆变换能精确对齐。
 *
 * 导出是为了让 test / bench 用**和生产完全同源**的派生——
 * 之前测试自己写了一份 sha256(seed).update(tag)，和生产不同源，
 * 等于"验 5 档 × 5 尺寸"其实没验到本函数（砚审 P2-10 / 复审 P2-4）。
 */
export function makeRngFactory(seed) {
  return (tag) => {
    const h = sha256(new Uint8Array([...seed, ...new TextEncoder().encode('|' + tag)]));
    return new Xoshiro128(new Uint8Array(h.buffer, h.byteOffset, 16));
  };
}

/**
 * 元数据与图像尺寸自洽断言（砚审 P1-3）
 *
 * 为什么需要：
 *   cropTo 用 subarray 裁图，越界会静默截断不报错。
 *   如果元数据里的 origW/origH 和混淆图对不上（拿错 .key、被改过），
 *   用户会得到一张"看起来还原成功"的废图。这条断言把它变成显式报错。
 */
function assertSizeConsistent(level, w, h, origW, origH, blockSize = 16) {
  let expected;
  switch (level) {
    case 'L1':
      expected = { w: origW, h: origH };
      break;
    case 'L2':
    case 'L5': {
      const N = Math.max(origW, origH);
      expected = { w: N, h: N };
      break;
    }
    case 'L3':
    case 'L4': {
      const bs = blockSize || 16;
      expected = { w: Math.ceil(origW / bs) * bs, h: Math.ceil(origH / bs) * bs };
      break;
    }
    default:
      throw new Error(`未知档位：${level}`);
  }
  if (w !== expected.w || h !== expected.h) {
    throw new Error(
      `元数据与图像尺寸不匹配：图是 ${w}×${h}，但 ${level} 档 + 原尺寸 ${origW}×${origH} 应该是 ${expected.w}×${expected.h}。` +
      `请确认没有拿错文件或改过元数据。`
    );
  }
}

/**
 * 混淆一张图。
 * @param {object} opts
 * @param {Uint8Array} opts.input   输入图片字节（PNG/JPEG）
 * @param {string} opts.level       'L1'..'L5'
 * @param {string} [opts.password]  密码；不传则随机种子
 * @param {'embedded'|'file'} [opts.keyMode='embedded']
 * @returns {{ png: Uint8Array, meta: object }}
 */
export function obfuscate({ input, level, password, keyMode = 'embedded', maxPixels }) {
  if (!LEVELS.includes(level)) throw new Error(`非法档位：${level}（可选 ${LEVELS.join('/')}）`);
  if (!['embedded', 'file'].includes(keyMode)) throw new Error(`非法 keyMode：${keyMode}`);

  const img = decodeImage(input);
  // 按档位算补边后的预算（砚审复审 3.1：否则会产出自己还原不了的图）
  assertPixelBudget(img.width, img.height, level, maxPixels);
  const usePassword = typeof password === 'string' && password.length > 0;

  let seed, meta;
  if (usePassword) {
    const salt = newSalt();
    const d = deriveSeed(password, salt);
    seed = d.seed;
    meta = buildMeta({
      level,
      origW: img.width,
      origH: img.height,
      salt,
      check: d.check,
      seedMode: 'password',
      iterations: PBKDF2_ITERATIONS,
      blockSize: BLOCK_SIZE,
      sizeCheck: computeSizeCheck(seed, level, img.width, img.height, BLOCK_SIZE),
    });
  } else {
    seed = newRandomSeed();
    meta = buildMeta({
      level,
      origW: img.width,
      origH: img.height,
      seed,
      seedMode: 'random',
      blockSize: BLOCK_SIZE,
      sizeCheck: computeSizeCheck(seed, level, img.width, img.height, BLOCK_SIZE),
    });
  }

  const obf = forward(img, level, makeRngFactory(seed), { blockSize: BLOCK_SIZE });
  const text = keyMode === 'embedded' ? { [META_KEYWORD]: JSON.stringify(meta) } : {};
  const png = encodePng(obf, text);
  return {
    png,
    meta,
    level,
    origW: img.width,
    origH: img.height,
    width: obf.width,
    height: obf.height,
  };
}

/**
 * 解混淆。
 * @param {object} opts
 * @param {Uint8Array} opts.input    混淆后的 PNG 字节
 * @param {string} [opts.password]   密码（密码模式必需）
 * @param {object} [opts.meta]       元数据（keyMode=file 时从 .key 文件读入）
 * @returns {{ png: Uint8Array, width: number, height: number }}
 */
export function deobfuscate({ input, password, meta: metaOverride, maxPixels }) {
  const img = decodeImage(input);
  assertPixelBudget(img.width, img.height, undefined, maxPixels);
  let meta = metaOverride ? parseMeta(metaOverride) : extractMetaFromText(img.text);
  if (!meta) {
    throw new Error(
      '这张图里没有 mirage 元数据。如果是 keyMode=file 生成的，请用 --key 指定 .key 文件。'
    );
  }

  let seed;
  if (meta.seedMode === 'password') {
    if (!password) throw new Error('这张图是密码模式生成的，需要 --password');
    const salt = fromHex(meta.salt);
    if (salt.length !== SALT_BYTES) throw new Error('元数据里的 salt 长度不对');
    // 只跑一次 PBKDF2（砚审 P1-6：原来 verifySeed + deriveSeed 各跑一遍，20 万次迭代跑两次）
    const derived = deriveSeed(password, salt);
    if (toHex(derived.check) !== meta.check) {
      throw new Error('密码错误（校验值对不上）');
    }
    seed = derived.seed;
  } else {
    if (!meta.seed) throw new Error('元数据缺少 seed（随机模式必须有）');
    seed = fromHex(meta.seed);
  }

  // 尺寸自洽断言（砚审 P1-3）：元数据说原图 a×b，那混淆图必须有对应尺寸。
  // 不匹配就报错，而不是让 cropTo 静默截断出一张"看起来成功"的废图。
  assertSizeConsistent(meta.level, img.width, img.height, meta.origW, meta.origH, meta.blockSize);

  // sizeCheck：挡住 assertSizeConsistent 挡不住的篡改（典型是宽高对调——
  // L2/L5 补边用 max(origW,origH)，对调后混淆图尺寸不变，断言照样过，但裁回会错位）
  // v2 起 parseMeta 已保证 sizeCheck 存在且非空，所以这里无条件校验。
  const actualSizeCheck = computeSizeCheck(seed, meta.level, meta.origW, meta.origH, meta.blockSize || BLOCK_SIZE);
  if (actualSizeCheck !== meta.sizeCheck) {
    throw new Error('元数据校验失败（sizeCheck 对不上）——文件可能被改过，或 .key 文件配错了。');
  }

  const restored = inverse(img, meta.level, makeRngFactory(seed), {
    origW: meta.origW,
    origH: meta.origH,
    blockSize: meta.blockSize || BLOCK_SIZE,
  });
  const png = encodePng(restored);
  return { png, width: restored.width, height: restored.height };
}

/**
 * 读一张图的混淆信息（不解混淆）。
 */
export function info({ input, meta: metaOverride }) {
  const img = decodeImage(input);
  const meta = metaOverride ? parseMeta(metaOverride) : extractMetaFromText(img.text);
  if (!meta) return { found: false };
  return {
    found: true,
    level: meta.level,
    levelName: describeLevel(meta.level),
    origWidth: meta.origW,
    origHeight: meta.origH,
    obfWidth: img.width,
    obfHeight: img.height,
    keyMode: meta.seedMode === 'password' ? 'password(embedded salt)' : 'random(seed stored)',
    createdAt: meta.createdAt,
  };
}

export function describeLevel(level) {
  switch (level) {
    case 'L1': return 'A 像素置换';
    case 'L2': return 'B Arnold 变换';
    case 'L3': return 'C 分块打乱';
    case 'L4': return 'C+D 分块 + 混沌异或';
    case 'L5': return 'B+D Arnold + 混沌异或';
    default: return level;
  }
}
