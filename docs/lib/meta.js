/**
 * 浏览器版元数据 —— 逻辑和 src/meta.js 完全一致。
 * 唯一的区别：computeSizeCheck 变成异步（WebCrypto 的 HMAC 是异步的）。
 */

import { hmacSha256, toHex } from './crypto.js';

export const META_KEYWORD = 'mirage-tide';
export const META_VERSION = 2;

/**
 * 尺寸校验值。
 * 和桌面版用同一个 HMAC 域串，两边算出来的必须一样。
 */
export async function computeSizeCheck(seed, level, origW, origH, blockSize) {
  const mac = await hmacSha256(seed, `mirage-tide/size/v2|${level}|${origW}x${origH}|${blockSize}`);
  return toHex(mac.subarray(0, 8));
}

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
  for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
  return meta;
}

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
  if (typeof obj.sizeCheck !== 'string' || obj.sizeCheck.length === 0) {
    throw new Error(
      '元数据不完整：v2 必须带 sizeCheck。' +
      '这通常意味着文件被改过（比如有人手动删了字段）。'
    );
  }
  return obj;
}
