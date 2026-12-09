/**
 * Node crypto 的薄封装 —— 统一返回 Uint8Array，避免 Buffer/Uint8Array 混用。
 */

import { pbkdf2Sync as nodePbkdf2Sync, createHmac, randomBytes as nodeRandomBytes, createHash } from 'node:crypto';

export function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  // node 的 pbkdf2 接受 string|Buffer，salt 用 Uint8Array 也兼容
  return new Uint8Array(nodePbkdf2Sync(password, salt, iterations, keylen, digest));
}

export function hmacSha256(key, data) {
  return new Uint8Array(createHmac('sha256', key).update(data).digest());
}

export function sha256(data) {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function randomBytes(n) {
  return new Uint8Array(nodeRandomBytes(n));
}
