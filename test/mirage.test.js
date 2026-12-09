/**
 * mirage-tide 测试套件
 *
 * 跑法：npm test
 *
 * 这里验的是「可逆性」和「失败条件」——不是「看起来对了」。
 * 每一条都必须能指出：如果实现错了，它会不会失败。
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

import { forward, inverse, LEVELS } from '../src/core/transforms.js';
import { Xoshiro128 } from '../src/core/prng.js';
import { obfuscate, deobfuscate, info, makeRngFactory } from '../src/index.js';
import { injectTextChunk, readTextChunk } from '../src/png-io.js';

// ───────────────────────────── 测试辅助 ─────────────────────────────

// 用生产同源的 makeRngFactory（砚审 P2-10：原来测试自己写了一份派生，没验到生产实现）
function randomImage(w, h, s0 = 12345) {
  const n = w * h * 4;
  const data = new Uint8Array(n);
  let s = s0 >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    data[i] = s & 0xff;
  }
  return { width: w, height: h, data };
}
function colorImage(w, h) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      png.data[i] = (x * 255 / w) | 0;
      png.data[i + 1] = (y * 255 / h) | 0;
      png.data[i + 2] = ((x ^ y) & 1) ? 200 : 40;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}
function readPng(buf) {
  return PNG.sync.read(Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
}
function pixelsEqual(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

const SEED = new Uint8Array(16).fill(42);
const SIZES = [
  [64, 64, '正方形'],
  [100, 80, '非方形不整除'],
  [37, 53, '质数尺寸'],
  [1, 1, '1x1'],
  [128, 64, '2:1 长方形'],
];

// ───────────────────────────── PRNG ─────────────────────────────

describe('PRNG (xoshiro128**)', () => {
  test('同种子产生同序列', () => {
    const a = new Xoshiro128(SEED);
    const b = new Xoshiro128(SEED);
    for (let i = 0; i < 1000; i++) assert.equal(a.next32(), b.next32());
  });

  test('不同种子产生不同序列', () => {
    const a = new Xoshiro128(new Uint8Array(16).fill(1));
    const b = new Xoshiro128(new Uint8Array(16).fill(2));
    let diff = 0;
    for (let i = 0; i < 100; i++) if (a.next32() !== b.next32()) diff++;
    assert.ok(diff > 95, `只有 ${diff}/100 个不同的随机值`);
  });

  test('shuffle 是真正的置换（不丢不重）', () => {
    const rng = new Xoshiro128(SEED);
    const arr = Array.from({ length: 500 }, (_, i) => i);
    rng.shuffle(arr);
    const sorted = [...arr].sort((x, y) => x - y);
    for (let i = 0; i < sorted.length; i++) assert.equal(sorted[i], i);
  });

  test('nextBelow 分布无偏', () => {
    const rng = new Xoshiro128(SEED);
    const cnt = new Array(10).fill(0);
    for (let i = 0; i < 100000; i++) cnt[rng.nextBelow(10)]++;
    const min = Math.min(...cnt);
    const max = Math.max(...cnt);
    assert.ok(min > 9600 && max < 10400, `分布偏差过大 min=${min} max=${max}`);
  });
});

// ───────────────────────────── 可逆性 ─────────────────────────────

describe('五档可逆性', () => {
  for (const level of LEVELS) {
    for (const [w, h, label] of SIZES) {
      test(`${level} · ${w}x${h} ${label}`, () => {
        const img = randomImage(w, h);
        const obf = forward(img, level, makeRngFactory(SEED));
        const back = inverse(obf, level, makeRngFactory(SEED), { origW: w, origH: h });
        assert.ok(pixelsEqual(img, back), '还原后像素与原图不一致');
      });
    }
  }
});

describe('变换的确定性', () => {
  for (const level of LEVELS) {
    test(`${level} · 同种子两次结果相同`, () => {
      const img = randomImage(32, 32);
      const a = forward(img, level, makeRngFactory(SEED));
      const b = forward(img, level, makeRngFactory(SEED));
      assert.ok(pixelsEqual(a, b));
    });

    test(`${level} · 不同种子结果不同`, () => {
      const img = randomImage(32, 32);
      const a = forward(img, level, makeRngFactory(new Uint8Array(16).fill(1)));
      const b = forward(img, level, makeRngFactory(new Uint8Array(16).fill(2)));
      assert.ok(!pixelsEqual(a, b), '不同种子产生了相同结果');
    });
  }
});

// ───────────────────────────── PNG chunk ─────────────────────────────

describe('PNG iTXt 元数据', () => {
  test('写入后能读回（含中文）', () => {
    const png = new PNG({ width: 8, height: 8 });
    png.data.fill(100);
    let buf = new Uint8Array(PNG.sync.write(png));
    const payload = JSON.stringify({ 测试: '中文', n: 123 });
    buf = injectTextChunk(buf, 'mirage-tide', payload);
    assert.equal(readTextChunk(buf, 'mirage-tide'), payload);
  });

  test('找不到的 keyword 返回 null', () => {
    const png = new PNG({ width: 8, height: 8 });
    png.data.fill(100);
    const buf = new Uint8Array(PNG.sync.write(png));
    assert.equal(readTextChunk(buf, 'mirage-tide'), null);
  });
});

// ───────────────────────────── 端到端 ─────────────────────────────

describe('端到端：混淆 → 还原', () => {
  const original = colorImage(120, 90);
  const origDecoded = readPng(original);
  const password = '测试密码-中文也行';

  for (const level of LEVELS) {
    test(`${level} 密码模式 + 嵌入元数据`, () => {
      const enc = obfuscate({ input: original, level, password, keyMode: 'embedded' });
      const dec = deobfuscate({ input: enc.png, password });
      assert.ok(pixelsEqual(origDecoded, readPng(dec.png)), '还原后像素不一致');
    });
  }

  test('随机种子 + 独立 .key 元数据', () => {
    const enc = obfuscate({ input: original, level: 'L5', keyMode: 'file' });
    const dec = deobfuscate({ input: enc.png, meta: enc.meta });
    assert.ok(pixelsEqual(origDecoded, readPng(dec.png)));
  });

  test('错误密码必须被拒绝（而不是解出噪声）', () => {
    const enc = obfuscate({ input: original, level: 'L3', password: '对的' });
    assert.throws(() => deobfuscate({ input: enc.png, password: '错的' }), /密码错误/);
  });

  test('无元数据的普通图必须被拒绝', () => {
    assert.throws(() => deobfuscate({ input: colorImage(20, 20), password: 'x' }), /没有 mirage 元数据/);
  });

  test('info 能读出档位和原尺寸', () => {
    const enc = obfuscate({ input: original, level: 'L4', password });
    const inf = info({ input: enc.png });
    assert.equal(inf.found, true);
    assert.equal(inf.level, 'L4');
    assert.equal(inf.origWidth, 120);
    assert.equal(inf.origHeight, 90);
  });
});
