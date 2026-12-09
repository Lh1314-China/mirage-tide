/**
 * 浏览器版密钥派生 —— 逻辑和 src/kdf.js 完全相同，只是变成异步。
 *
 * 常量必须和桌面版一字不差，否则两边派生的种子不同、图就不能互解。
 */

import { pbkdf2, hmacSha256, randomBytes, toHex, fromHex } from './crypto.js';

export const PBKDF2_ITERATIONS = 200_000;
export const SALT_BYTES = 16;
export const SEED_BYTES = 32;
export const CHECK_BYTES = 8;
const CHECK_LABEL = 'mirage-tide/check/v1';

export async function deriveSeed(password, salt) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('密码不能为空');
  }
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    throw new Error(`salt 必须是 ${SALT_BYTES} 字节`);
  }
  const seed = await pbkdf2(password, salt, PBKDF2_ITERATIONS, SEED_BYTES);
  const check = (await hmacSha256(seed, CHECK_LABEL)).subarray(0, CHECK_BYTES);
  return { seed, check };
}

export function newSalt() {
  return randomBytes(SALT_BYTES);
}

export function newRandomSeed() {
  return randomBytes(SEED_BYTES);
}

export { toHex, fromHex };
