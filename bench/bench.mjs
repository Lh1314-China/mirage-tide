/**
 * 性能基准 —— npm run bench
 *
 * 和 README 里的表对应，但**把变换和 PNG 编码分开计**（砚审 P1-7 指出：
 * 只测变换会让人以为端到端是那个数）。
 */

import { PNG } from 'pngjs';
import { forward, inverse, LEVELS } from '../src/core/transforms.js';
import { encodePng } from '../src/png-io.js';
import { makeRngFactory } from '../src/index.js';

function makeImg(w, h) {
  const data = new Uint8Array(w * h * 4);
  let s = 12345;
  for (let i = 0; i < data.length; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    data[i] = s & 0xff;
  }
  return { width: w, height: h, data };
}

const SEED = new Uint8Array(16).fill(42);

console.log('尺寸        档  变换(ms)  PNG编码(ms)  合计(ms)');
console.log('─'.repeat(56));

for (const [w, h] of [[1000, 1000], [4000, 3000]]) {
  const img = makeImg(w, h);
  for (const lv of LEVELS) {
    const t0 = performance.now();
    const obf = forward(img, lv, makeRngFactory(SEED));
    const t1 = performance.now();
    encodePng(obf, {});
    const t2 = performance.now();
    // 逆变换（不为编码再测一次）
    inverse(obf, lv, makeRngFactory(SEED), { origW: w, origH: h });
    const t3 = performance.now();
    const label = `${w}x${h}`.padEnd(12);
    console.log(
      `${label}${lv}  ${(t1 - t0).toFixed(0).padStart(8)}  ${(t2 - t1).toFixed(0).padStart(11)}  ${(t3 - t0).toFixed(0).padStart(8)}   (还原额外 ${(t3 - t2).toFixed(0)}ms)`
    );
  }
  console.log('');
}

console.log('注：PNG 编码对"全噪声"最吃亏——deflate 压不动，所以 L4/L5 的编码时间明显更高。');
