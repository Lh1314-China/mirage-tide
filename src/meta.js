/**
 * 元数据 —— 混淆后的图必须能被认出来 「用了哪档、原尺寸多少、怎么派生种子」。
 *
 * 两种存放方式（你在需求里选的 C：都支持）：
 *   1. embedded —— 写进 PNG 的 tEXt 块，图本身自带全部信息
 *   2. file     —— 单独的 .key JSON 文件，图里什么都不留
 *
 * 注意：embedded 模式下，看图工具或任何能读 tEXt 的人都能看到元数据
 * （包括用到哪档、盐、校验值）。种子本身不会明文出现在元数据里——
 * 密码模式下种子是「密码 + 盐」现算的，元数据里只有盐。
 */

import { hmacSha256 } from './crypto-util.js';

export const META_KEYWORD = 'mirage-tide';
/**
 * v2（砚审复审 2.1-Q3）：sizeCheck 从「可选」变「必填」。
 * 原因：v1 时 `if (meta.sizeCheck)` 让「删掉字段 / 空串」成为静默绕过口，
 * 三条路径都能让宽高对调或 blockSize 篡改在无校验下通过。
 * 0.1.0 是首版，没有历史包袱，所以直接把缺字段变成显式错误。
 */
export const META_VERSION = 2;

/**
 * 尺寸校验值（砚审 P1-3 的补充）
 *
 * 为什么单靠 assertSizeConsistent 不够：
 *   L2/L5 补边用 max(origW, origH)，所以 origW=40,origH=30 和 origW=30,origH=40
 *   补出来的混淆图尺寸都是 40×40 —— 断言能过，但裁回时宽高对调，整张错位。
 *   所以需要一个**跟种子绑定**的校验值，任何对 level/origW/origH 的篡改都会对不上。
 */
export function computeSizeCheck(seed, level, origW, origH, blockSize) {
  return toHex(hmacSha256(seed, `mirage-tide/size/v2|${level}|${origW}x${origH}|${blockSize}`).subarray(0, 8));
}
/** 构造元数据对象 */
export function buildMeta({
  level,
  origW,
  origH,
  salt,
  check,
  seedMode,
  seed,
  iterations,
  blockSize = 16,
  sizeCheck,
}) {
  const meta = {
    v: META_VERSION,
    app: 'mirage-tide',
    level,
    origW,
    origH,
    blockSize,
    sizeCheck,
    createdAt: new Date().toISOString(),
    kdf: seedMode === 'password' ? 'pbkdf2-sha256' : 'random',
    iterations: seedMode === 'password' ? iterations : undefined,
    salt: seedMode === 'password' ? toHex(salt) : undefined,
    check: seedMode === 'password' ? toHex(check) : undefined,
    seedMode,
    seed: seedMode === 'random' ? toHex(seed) : undefined,
  };
  // 去掉 undefined 字段，避免 JSON 里出现 "iterations":undefined
  for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
  return meta;
}

/** 解析并校验元数据；字段缺失或版本不对就抛明确错误 */
export function parseMeta(raw) {
  let obj;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new Error('元数据不是合法 JSON');
    }
  } else {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object') throw new Error('元数据为空');
  if (obj.app !== 'mirage-tide') throw new Error(`不是 mirage-tide 的元数据（app=${obj.app}）`);
  if (obj.v !== META_VERSION) throw new Error(`元数据版本不支持：${obj.v}（当前 ${META_VERSION}）`);
  if (!['L1', 'L2', 'L3', 'L4', 'L5'].includes(obj.level)) throw new Error(`非法档位：${obj.level}`);
  if (!Number.isInteger(obj.origW) || !Number.isInteger(obj.origH) || obj.origW <= 0 || obj.origH <= 0) {
    throw new Error('元数据缺少合法的 origW/origH');
  }
  if (!['password', 'random'].includes(obj.seedMode)) throw new Error(`非法 seedMode：${obj.seedMode}`);
  // v2 起 sizeCheck 必填（砚审复审 2.1-Q3）：删字段/空串必须变成显式失败，不能静默降级
  if (typeof obj.sizeCheck !== 'string' || obj.sizeCheck.length === 0) {
    throw new Error(
      '元数据不完整：v2 必须带 sizeCheck。' +
      '这通常意味着文件被改过（比如有人手动删了字段）。'
    );
  }
  return obj;
}

/** 从 PNG 的 text 对象里取元数据 */
export function extractMetaFromText(text) {
  if (!text || !text[META_KEYWORD]) return null;
  return parseMeta(text[META_KEYWORD]);
}

function toHex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}
