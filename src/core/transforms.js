/**
 * 五档可逆变换 —— 每一步都必须能倒着走回去。
 *
 * 统一约定：
 *   - 图像 = { width, height, data: Uint8Array(RGBA) }，长度 = w*h*4
 *   - forward(img, level, makeRng) → 混淆后的图（尺寸可能被补边放大）
 *   - inverse(img, level, makeRng, { origW, origH }) → 还原并裁回原尺寸
 *   - rng 必须是「同种子同序列」的 Xoshiro128 实例，且正逆变换各用一份**独立实例**
 *
 * 为什么 forward 后尺寸会变？
 *   Arnold 需要正方形；(块)置换需要块大小整数倍。
 *   所以统一「补边 → 变换 → 记原尺寸」，逆向时裁回。
 *   原尺寸必须存在元数据里，这是不可省略的。
 *
 * 档位：
 *   L1 = A 像素置换
 *   L2 = B Arnold（补成正方形）
 *   L3 = C 分块打乱（补成块整数倍）
 *   L4 = C → D
 *   L5 = B → D
 */

const DEFAULT_BLOCK = 16;

// ───────────────────────────── 补边 / 裁剪 ─────────────────────────────

/** 补边到正方形，边长 N = max(w,h)。返回 {img, N, padded} */
function padToSquare(img) {
  const N = Math.max(img.width, img.height);
  if (img.width === N && img.height === N) {
    return { img: { width: N, height: N, data: img.data }, N, padded: false };
  }
  const out = new Uint8Array(N * N * 4);
  for (let y = 0; y < img.height; y++) {
    out.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), y * N * 4);
  }
  return { img: { width: N, height: N, data: out }, N, padded: true };
}

/** 补边到 block 的整数倍。返回 {img, w, h, padded} */
function padToBlock(img, bs) {
  const w = Math.ceil(img.width / bs) * bs;
  const h = Math.ceil(img.height / bs) * bs;
  if (w === img.width && h === img.height) {
    return { img: { width: w, height: h, data: img.data }, w, h, padded: false };
  }
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < img.height; y++) {
    out.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), y * w * 4);
  }
  return { img: { width: w, height: h, data: out }, w, h, padded: true };
}

/** 把 img 裁回 w×h（从左上角裁） */
function cropTo(img, w, h) {
  if (img.width === w && img.height === h) return img;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    out.set(img.data.subarray(y * img.width * 4, y * img.width * 4 + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

// ───────────────────────────── A. 像素置换（尺寸不变） ─────────────────────────────

function buildPermutation(n, rng) {
  const perm = new Uint32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  rng.shuffle(perm);
  return perm;
}

/** 是否能安全地用 Uint32Array 视图（4 字节对齐） */
function canUse32(data) {
  return data.byteOffset % 4 === 0 && data.byteLength % 4 === 0;
}

export function permuteForward(img, rng) {
  const n = img.width * img.height;
  const src = img.data;
  const out = new Uint8Array(src.length);
  const perm = buildPermutation(n, rng);
  if (canUse32(src)) {
    // 整块搬 4 字节，比逐字节赋 4 次快得多
    const s32 = new Uint32Array(src.buffer, src.byteOffset, n);
    const o32 = new Uint32Array(out.buffer, out.byteOffset, n);
    for (let i = 0; i < n; i++) o32[perm[i]] = s32[i];
  } else {
    for (let i = 0; i < n; i++) {
      const p = perm[i] * 4;
      const s = i * 4;
      out[p] = src[s];
      out[p + 1] = src[s + 1];
      out[p + 2] = src[s + 2];
      out[p + 3] = src[s + 3];
    }
  }
  return { width: img.width, height: img.height, data: out };
}

export function permuteInverse(img, rng) {
  const n = img.width * img.height;
  const src = img.data;
  const out = new Uint8Array(src.length);
  const perm = buildPermutation(n, rng);
  if (canUse32(src)) {
    const s32 = new Uint32Array(src.buffer, src.byteOffset, n);
    const o32 = new Uint32Array(out.buffer, out.byteOffset, n);
    for (let i = 0; i < n; i++) o32[i] = s32[perm[i]];
  } else {
    for (let i = 0; i < n; i++) {
      const p = perm[i] * 4;
      const d = i * 4;
      out[d] = src[p];
      out[d + 1] = src[p + 1];
      out[d + 2] = src[p + 2];
      out[d + 3] = src[p + 3];
    }
  }
  return { width: img.width, height: img.height, data: out };
}

// ───────────────────────────── B. Arnold（补成正方形） ─────────────────────────────

/**
 * 2×2 矩阵模 N 乘法（Arnold 变换的核心）
 */
function matMul2(A, B, N) {
  const a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3];
  const b0 = B[0], b1 = B[1], b2 = B[2], b3 = B[3];
  return [
    (a0 * b0 + a1 * b2) % N,
    (a0 * b1 + a1 * b3) % N,
    (a2 * b0 + a3 * b2) % N,
    (a2 * b1 + a3 * b3) % N,
  ];
}

/**
 * 矩阵快速幂：A^k mod N
 *
 * 为什么要这个？
 *   原来迭代 24 次 = 扫 24 遍全图。而 Arnold 变换本质是同一个 2×2 矩阵反复相乘，
 *   所以 A^24 可以用快速幂算出来（约 5 次矩阵乘法），然后**只扫一遍图**。
 *   结果完全等价，耗时从 24 遍降到 1 遍。
 */
function matPow2(A, k, N) {
  let result = [1, 0, 0, 1];
  let base = A.slice();
  while (k > 0) {
    if (k & 1) result = matMul2(result, base, N);
    base = matMul2(base, base, N);
    k >>= 1;
  }
  return result;
}

const ARNOLD_FWD = [1, 1, 1, 2]; // [[1,1],[1,2]]
const ARNOLD_INV = [2, -1, -1, 1]; // [[2,-1],[-1,1]]

/** 用给定矩阵 M 做一次整图映射：dst[ny,nx] = src[y,x] */
function arnoldApply(src, N, M) {
  const out = new Uint8Array(src.length);
  const a = M[0], b = M[1], c = M[2], d = M[3];
  if (canUse32(src)) {
    const s32 = new Uint32Array(src.buffer, src.byteOffset, N * N);
    const o32 = new Uint32Array(out.buffer, out.byteOffset, N * N);
    for (let y = 0; y < N; y++) {
      const yBase = y * N;
      for (let x = 0; x < N; x++) {
        let nx = a * x + b * y;
        nx %= N;
        if (nx < 0) nx += N;
        let ny = c * x + d * y;
        ny %= N;
        if (ny < 0) ny += N;
        o32[ny * N + nx] = s32[yBase + x];
      }
    }
    return out;
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let nx = a * x + b * y; nx %= N; if (nx < 0) nx += N;
      let ny = c * x + d * y; ny %= N; if (ny < 0) ny += N;
      const s = (y * N + x) * 4;
      const dd = (ny * N + nx) * 4;
      out[dd] = src[s];
      out[dd + 1] = src[s + 1];
      out[dd + 2] = src[s + 2];
      out[dd + 3] = src[s + 3];
    }
  }
  return out;
}

function arnoldForwardOnce(src, N, iterations) {
  const M = matPow2(ARNOLD_FWD, iterations, N);
  return arnoldApply(src, N, M);
}

function arnoldInverseOnce(src, N, iterations) {
  // 逆矩阵的 k 次幂 = (A^-1)^k
  const M = matPow2(ARNOLD_INV, iterations, N);
  return arnoldApply(src, N, M);
}

export function arnoldForward(img, rng) {
  const { img: p, N } = padToSquare(img);
  const iterations = 8 + rng.nextBelow(17); // 8~24
  // 矩阵快速幂：24 次迭代压成 1 次遍历
  const cur = arnoldForwardOnce(p.data, N, iterations);
  return { width: N, height: N, data: cur };
}

export function arnoldInverse(img, rng, origW, origH) {
  const N = img.width; // 混淆图是正方形
  if (img.height !== N) throw new Error('L2 inverse expects square input');
  const iterations = 8 + rng.nextBelow(17);
  const cur = arnoldInverseOnce(img.data, N, iterations);
  return cropTo({ width: N, height: N, data: cur }, origW, origH);
}

// ───────────────────────────── C. 分块打乱（补成块整数倍） ─────────────────────────────

function blockGrid(img, bs) {
  const bw = Math.ceil(img.width / bs);
  const bh = Math.ceil(img.height / bs);
  return { bw, bh, total: bw * bh };
}

/** 生成块置换表：order[dst] = src */
function buildBlockOrder(total, rng) {
  const order = new Uint32Array(total);
  for (let i = 0; i < total; i++) order[i] = i;
  rng.shuffle(order);
  return order;
}

export function blockScrambleForward(img, rng, blockSize = DEFAULT_BLOCK) {
  const { img: p } = padToBlock(img, blockSize);
  const w = p.width, h = p.height;
  const { bw, total } = blockGrid(p, blockSize);
  const order = buildBlockOrder(total, rng);
  const src = p.data;
  const out = new Uint8Array(src.length);
  // 所有块现在都是 blockSize × blockSize（因为补过边）
  for (let dst = 0; dst < total; dst++) {
    const sb = order[dst];
    const sx = (sb % bw) * blockSize;
    const sy = Math.floor(sb / bw) * blockSize;
    const dx = (dst % bw) * blockSize;
    const dy = Math.floor(dst / bw) * blockSize;
    for (let row = 0; row < blockSize; row++) {
      const so = ((sy + row) * w + sx) * 4;
      const dof = ((dy + row) * w + dx) * 4;
      out.set(src.subarray(so, so + blockSize * 4), dof);
    }
  }
  return { width: w, height: h, data: out };
}

export function blockScrambleInverse(img, rng, origW, origH, blockSize = DEFAULT_BLOCK) {
  const w = img.width, h = img.height;
  const { bw, total } = blockGrid(img, blockSize);
  const order = buildBlockOrder(total, rng);
  const src = img.data;
  const out = new Uint8Array(src.length);
  // 正向：out[dst] = in[order[dst]]
  // 逆向：out[order[dst]] = in[dst]
  for (let dst = 0; dst < total; dst++) {
    const sb = order[dst];
    const dx = (sb % bw) * blockSize;
    const dy = Math.floor(sb / bw) * blockSize;
    const sx = (dst % bw) * blockSize;
    const sy = Math.floor(dst / bw) * blockSize;
    for (let row = 0; row < blockSize; row++) {
      const so = ((sy + row) * w + sx) * 4;
      const dof = ((dy + row) * w + dx) * 4;
      out.set(src.subarray(so, so + blockSize * 4), dof);
    }
  }
  return cropTo({ width: w, height: h, data: out }, origW, origH);
}

// ───────────────────────────── D. 混沌异或（尺寸不变） ─────────────────────────────

export function chaosXor(img, rng) {
  const n = img.data.length;
  const out = new Uint8Array(n);
  const mask = rng.fillBytes(new Uint8Array(n));
  const src = img.data;
  for (let i = 0; i < n; i++) out[i] = src[i] ^ mask[i];
  return { width: img.width, height: img.height, data: out };
}

// ───────────────────────────── 档位编排 ─────────────────────────────

export const LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];

/**
 * 正向变换。
 * @param img {width,height,data}
 * @param level 'L1'..'L5'
 * @param makeRng (tag)=>Xoshiro128
 * @returns 混淆后的图（尺寸可能变大）
 */
export function forward(img, level, makeRng, opts = {}) {
  const bs = opts.blockSize || DEFAULT_BLOCK;
  switch (level) {
    case 'L1':
      return permuteForward(img, makeRng('A'));
    case 'L2':
      return arnoldForward(img, makeRng('B'));
    case 'L3':
      return blockScrambleForward(img, makeRng('C'), bs);
    case 'L4': {
      const c = blockScrambleForward(img, makeRng('C'), bs);
      return chaosXor(c, makeRng('D'));
    }
    case 'L5': {
      const b = arnoldForward(img, makeRng('B'));
      return chaosXor(b, makeRng('D'));
    }
    default:
      throw new Error(`unknown level: ${level}`);
  }
}

/**
 * 逆向变换。
 * @param img 混淆后的图
 * @param level 'L1'..'L5'
 * @param makeRng (tag)=>Xoshiro128
 * @param opts { origW, origH } 原尺寸（L2/L3/L4/L5 必需；L1 忽略）
 */
export function inverse(img, level, makeRng, opts = {}) {
  const { origW, origH } = opts;
  const bs = opts.blockSize || DEFAULT_BLOCK;
  switch (level) {
    case 'L1':
      return permuteInverse(img, makeRng('A'));
    case 'L2':
      if (!origW || !origH) throw new Error('L2 inverse requires origW/origH');
      return arnoldInverse(img, makeRng('B'), origW, origH);
    case 'L3':
      if (!origW || !origH) throw new Error('L3 inverse requires origW/origH');
      return blockScrambleInverse(img, makeRng('C'), origW, origH, bs);
    case 'L4': {
      if (!origW || !origH) throw new Error('L4 inverse requires origW/origH');
      const d = chaosXor(img, makeRng('D'));
      return blockScrambleInverse(d, makeRng('C'), origW, origH, bs);
    }
    case 'L5': {
      if (!origW || !origH) throw new Error('L5 inverse requires origW/origH');
      const d = chaosXor(img, makeRng('D'));
      return arnoldInverse(d, makeRng('B'), origW, origH);
    }
    default:
      throw new Error(`unknown level: ${level}`);
  }
}
