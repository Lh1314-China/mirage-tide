/**
 * 密钥派生 —— 把用户密码变成 32 字节种子。
 *
 * 为什么不用密码直接当种子？
 *   密码熵低（「123456」只有几十位），直接当种子等于没加密。
 *   PBKDF2 用 20 万次迭代把「一分钟能猜一万次」压到「一分钟能猜十次」。
 *
 * 为什么带 salt？
 *   同一个密码在不同图里必须派生出不同种子，否则攻击者拿一张图反推全部。
 *
 * check 值是什么？
 *   从派生种子再 HMAC 一次，前 8 字节。
 *   解混淆时重算并比对——对不上就是密码错，能给出明确报错，而不是解出一堆噪声。
 */

import { pbkdf2Sync, hmacSha256, randomBytes } from './crypto-util.js';

/** 迭代次数：够慢到抗暴力，又不至于让用户等太久（约 0.15~0.3s） */
export const PBKDF2_ITERATIONS = 200_000;
export const SALT_BYTES = 16;
export const SEED_BYTES = 32;
export const CHECK_BYTES = 8;
const CHECK_LABEL = 'mirage-tide/check/v1';

/**
 * 从密码派生种子。
 * @param password 用户密码（字符串）
 * @param salt 16 字节盐（Uint8Array）
 * @returns { seed: Uint8Array(32), check: Uint8Array(8) }
 */
export function deriveSeed(password, salt) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('密码不能为空');
  }
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    throw new Error(`salt 必须是 ${SALT_BYTES} 字节`);
  }
  const seed = pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, SEED_BYTES, 'sha256');
  const check = hmacSha256(seed, CHECK_LABEL).subarray(0, CHECK_BYTES);
  return { seed, check };
}

/** 生成随机盐 */
export function newSalt() {
  return new Uint8Array(randomBytes(SALT_BYTES));
}

/**
 * 无密码模式：随机生成种子。
 * 这种模式下种子本身就是密钥，必须存在元数据或 .key 文件里，丢了就还原不了。
 */
export function newRandomSeed() {
  return new Uint8Array(randomBytes(SEED_BYTES));
}

export function toHex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0) throw new Error('非法 hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const v = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(v)) throw new Error('非法 hex');
    out[i] = v;
  }
  return out;
}
