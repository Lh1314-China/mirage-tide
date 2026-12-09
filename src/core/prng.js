/**
 * 确定性伪随机数发生器 —— xoshiro128**
 *
 * 为什么自己写而不用 Math.random？
 *   Math.random 不可复现，混淆后无法还原。可逆变换必须用「同种子产生同一序列」的 PRNG。
 *
 * 为什么是 xoshiro128** 而不是 xorshift/Mersenne？
 *   - 128 位状态，周期 2^128-1，质量足够
 *   - 每步只做位运算和乘法，单次 ~1ns
 *   - 实现 20 行，可审计，无依赖
 *
 * 种子从哪来：KMAC/PBKDF2 派生出的 16 字节，或直接给 32 位整数四元组。
 */

export class Xoshiro128 {
  constructor(seed) {
    // seed: Uint8Array(16) 或 [u32,u32,u32,u32]
    let s0, s1, s2, s3;
    if (seed instanceof Uint8Array) {
      if (seed.length < 16) throw new Error('xoshiro128 needs 16 bytes of seed');
      const v = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);
      s0 = v.getUint32(0, true);
      s1 = v.getUint32(4, true);
      s2 = v.getUint32(8, true);
      s3 = v.getUint32(12, true);
    } else if (Array.isArray(seed) && seed.length === 4) {
      [s0, s1, s2, s3] = seed;
    } else {
      throw new Error('xoshiro128 seed must be Uint8Array(16) or [u32,u32,u32,u32]');
    }
    // 全零状态会退化成永远输出 0，必须避免
    if ((s0 | s1 | s2 | s3) === 0) s0 = 0x9e3779b9;
    this.s = new Uint32Array([s0 >>> 0, s1 >>> 0, s2 >>> 0, s3 >>> 0]);
  }

  /** 下一个 32 位无符号整数 */
  next32() {
    const s = this.s;
    const result = (Math.imul(rotl(Math.imul(s[1], 5), 7), 9)) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return result;
  }

  /** 返回 [0, bound) 的整数，无偏（拒绝采样，避免取模偏差） */
  nextBelow(bound) {
    if (!Number.isInteger(bound) || bound <= 0) throw new Error('bound must be positive integer');
    if (bound === 1) return 0;
    // 拒绝采样：32 位均匀分布，丢弃超出最大完整倍数的部分
    const limit = Math.floor(0x100000000 / bound) * bound;
    let x;
    do {
      x = this.next32();
    } while (x >= limit);
    return x % bound;
  }

  /** Fisher-Yates 洗牌（原地） */
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.nextBelow(i + 1);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  /** 填满一个 Uint8Array（用于 XOR 掩码） */
  fillBytes(buf) {
    const n = buf.length;
    let i = 0;
    while (i + 4 <= n) {
      const x = this.next32();
      buf[i] = x & 0xff;
      buf[i + 1] = (x >>> 8) & 0xff;
      buf[i + 2] = (x >>> 16) & 0xff;
      buf[i + 3] = (x >>> 24) & 0xff;
      i += 4;
    }
    if (i < n) {
      const x = this.next32();
      for (let k = 0; i < n; i++, k += 8) buf[i] = (x >>> k) & 0xff;
    }
    return buf;
  }
}

function rotl(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}
