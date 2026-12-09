/**
 * 浏览器版加密层 —— 用 WebCrypto 替代 Node 的 node:crypto。
 *
 * 和 src/crypto-util.js 的对应关系：
 *   pbkdf2Sync  → pbkdf2（异步，WebCrypto 只有异步版）
 *   hmacSha256  → hmacSha256（异步）
 *   sha256      → sha256（异步）
 *   randomBytes → randomBytes（同步，getRandomValues 是同步的）
 *
 * 所有函数都返回 Uint8Array，和 Node 版保持同样的调用习惯（除了要 await）。
 */

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

function toU8(x) {
  if (typeof x === 'string') return enc.encode(x);
  return x instanceof Uint8Array ? x : new Uint8Array(x);
}

/**
 * PBKDF2-SHA256。
 * WebCrypto 的 deriveBits 一次搞定，不需要自己循环。
 */
export async function pbkdf2(password, salt, iterations, keylen) {
  const baseKey = await subtle.importKey(
    'raw',
    toU8(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: toU8(salt), iterations, hash: 'SHA-256' },
    baseKey,
    keylen * 8
  );
  return new Uint8Array(bits);
}

export async function hmacSha256(key, data) {
  const k = await subtle.importKey(
    'raw',
    toU8(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await subtle.sign('HMAC', k, toU8(data));
  return new Uint8Array(sig);
}

export async function sha256(data) {
  return new Uint8Array(await subtle.digest('SHA-256', toU8(data)));
}

export function randomBytes(n) {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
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
