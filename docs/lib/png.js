/**
 * 浏览器版 PNG 读写。
 *
 * 为什么不能直接用 canvas：
 *   canvas.toBlob('image/png') 只能输出**标准 PNG**，不允许塞自定义 chunk。
 *   而 mirage 的「一张图带走全部信息」全靠 iTXt 里的元数据。
 *   → 所以解码用原生（createImageBitmap 快），编码必须自己拼。
 *
 * 为什么 IDAT 用 CompressionStream：
 *   PNG 的 IDAT 是 zlib 格式，浏览器原生 CompressionStream('deflate') 产出的
 *   正好是 zlib 流（带 0x78 头）——和 Node 的 zlib.deflateSync 完全兼容。
 */

// ─────────────────────── CRC32 ───────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, start, len) {
  let c = 0xffffffff;
  for (let i = 0; i < len; i++) c = CRC_TABLE[(c ^ buf[start + i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 4 + data.length));
  return out;
}

// ─────────────────────── iTXt 构造/解析 ───────────────────────

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

/** 构造 iTXt 的 data 部分（不压缩，compFlag=0） */
function makeItxtData(keyword, value) {
  const kw = textEnc.encode(keyword);
  const val = textEnc.encode(value);
  // 结构：keyword \0 compFlag compMethod langTag \0 transKeyword \0 text
  const parts = [
    kw,
    new Uint8Array([0]),      // keyword 结束符
    new Uint8Array([0]),      // compFlag = 0（不压缩）
    new Uint8Array([0]),      // compMethod = 0
    new Uint8Array([0]),      // langTag 空 + 结束符
    new Uint8Array([0]),      // transKeyword 空 + 结束符
    val,
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * 从 PNG 字节里扫出所有 iTXt / tEXt 的 keyword → value。
 * 只做最小解析，够用即可。
 */
export function readTextChunks(bytes) {
  const result = {};
  // PNG 签名 8 字节
  if (bytes.length < 8) return result;
  let off = 8;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    if (len > bytes.length - off - 12) break;  // 损坏或越界
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const dataStart = off + 8;
    if (type === 'iTXt') {
      // keyword \0 ...
      let kwEnd = dataStart;
      while (kwEnd < dataStart + len && bytes[kwEnd] !== 0) kwEnd++;
      const keyword = textDec.decode(bytes.subarray(dataStart, kwEnd));
      // compFlag 在 kwEnd+1
      let p = kwEnd + 1;
      const compFlag = bytes[p];
      p += 2; // compFlag + compMethod
      // langTag \0
      while (p < dataStart + len && bytes[p] !== 0) p++;
      p++;
      // transKeyword \0
      while (p < dataStart + len && bytes[p] !== 0) p++;
      p++;
      if (compFlag === 0 && !(keyword in result)) {
        result[keyword] = textDec.decode(bytes.subarray(p, dataStart + len));
      }
    } else if (type === 'tEXt') {
      let kwEnd = dataStart;
      while (kwEnd < dataStart + len && bytes[kwEnd] !== 0) kwEnd++;
      const keyword = textDec.decode(bytes.subarray(dataStart, kwEnd));
      // 2026-12-09 砚审 P2-3.3：重复 keyword 取**第一个**，和桌面 png-io.js
      // 的 readTextChunk（命中即 return）保持一致。之前这里是覆盖写（最后一个赢），
      // 同一张图两端会读出不同 meta；随机模式的 seed 就在 meta 里。
      if (!(keyword in result)) {
        result[keyword] = textDec.decode(bytes.subarray(kwEnd + 1, dataStart + len));
      }
    } else if (type === 'IEND') {
      break;
    }
    off = dataStart + len + 4; // 跳过 CRC
  }
  return result;
}

// ─────────────────────── 压缩（zlib） ───────────────────────

/**
 * 用浏览器原生 CompressionStream('deflate') 压成 zlib 流。
 * 不支持时退回无压缩（stored 块）。
 */
async function zlibDeflate(raw) {
  // 2026-12-09 砚审 P1-3：没有 CompressionStream 时**不许**退回 raw。
  // raw 是未压缩的扫描线，塞进 IDAT 就是一张谁都打不开的废图，
  // 而界面会照常显示「已混淆」——用户拿到的是坏文件却以为自己成功了。
  // 宁可明确失败，也不要静默产出坏文件。
  if (typeof CompressionStream === 'undefined') {
    throw new Error('这个浏览器太老，不支持 CompressionStream，没法生成 PNG。请升级浏览器（Safari 需 16.4 以上）。');
  }
  const cs = new CompressionStream('deflate');
  // 2026-12-09 收口自检抓到的坑：`await writer.write(raw)` 在**没有消费者**时
  // 会卡在背压上——TransformStream 的可读端没人读，写端的 promise 就永远不 resolve。
  // 48MB 的扫描线必死，小图侥幸能过（所以小尺寸用例抓不到）。
  // → 先把读端接上（startReading 立即开始抽水），再写。
  const reading = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  try {
    await writer.write(raw);
    await writer.close();
  } catch (e) {
    // 读端也要接住，否则会漏一个未处理的 rejection
    try { await reading; } catch { /* already reported below */ }
    throw new Error(`PNG 压缩失败：${e && e.message ? e.message : '未知错误'}`);
  }
  const buf = await reading;
  return new Uint8Array(buf);
}

// ─────────────────────── 解码 ───────────────────────

/**
 * 自己解 PNG —— 为什么不用 canvas：
 *   canvas 内部是预乘 alpha，getImageData 反预乘时会四舍五入。
 *   mirage 的 chaosXor 会把 alpha 也 XOR 成随机值（半透明像素遍地），
 *   经 canvas 往返 57 会变 56，逐像素一致性就没了。
 *   premultiplyAlpha:'none' 也救不了，合成管线照样过。
 *   → 只有自己 inflate + unfilter，才能保证像素一个bit都不差。
 */
async function zlibInflate(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('这个浏览器不支持 DecompressionStream，无法无损解码 PNG');
  }
  const ds = new DecompressionStream('deflate');
  // 同上：先接读端再写，避免背压死锁。
  const reading = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  try {
    // 不 await 就会留下未处理的 rejection（实测能把 Node 进程直接干掉）。
    await writer.write(bytes);
    await writer.close();
  } catch (e) {
    try { await reading; } catch { /* already reported below */ }
    throw new Error('PNG 数据损坏，解压失败（文件可能不完整）');
  }
  try {
    return new Uint8Array(await reading);
  } catch (e) {
    throw new Error('PNG 数据损坏，解压失败（文件可能不完整）');
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 解 PNG 成 RGBA。
 * 只支持 8-bit、非隔行、colorType 0/2/4/6（灰度/RGB/灰度+alpha/RGBA）——
 * 覆盖实际会遇到的绝大多数图。16-bit 会明确报错（和桌面版一致）。
 */
export async function decodePng(bytes) {
  if (bytes.length < 8) throw new Error('不是 PNG（太短）');
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error('不是 PNG（签名不对）');

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let ihdr = null;
  const idatParts = [];

  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const dataStart = off + 8;
    if (type === 'IHDR') {
      ihdr = {
        width: dv.getUint32(dataStart),
        height: dv.getUint32(dataStart + 4),
        bitDepth: bytes[dataStart + 8],
        colorType: bytes[dataStart + 9],
        compression: bytes[dataStart + 10],
        filter: bytes[dataStart + 11],
        interlace: bytes[dataStart + 12],
      };
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    off = dataStart + len + 4;
  }

  if (!ihdr) throw new Error('PNG 缺少 IHDR');
  if (ihdr.bitDepth !== 8) {
    throw new Error(`不支持 ${ihdr.bitDepth}-bit PNG（只支持 8-bit）`);
  }
  if (ihdr.interlace !== 0) throw new Error('不支持隔行扫描 PNG');
  if (![0, 2, 4, 6].includes(ihdr.colorType)) {
    throw new Error(`不支持的 PNG 颜色类型：${ihdr.colorType}（调色板图请先转换）`);
  }
  // 2026-12-09 砚审 P1-1：预算必须在**解压之前**判，而且不依赖 IDAT 是否存在。
  // 之前 assertPixelBudget 排在 decodeImage 之后：一张 IHDR 写 8000×8000、
  // IDAT 只有几百字节的文件，会先吃掉 256MB 再被告知「图太大」，
  // 手机上一个标签页就没了。这里按声明尺寸先挡一道。
  const pixels = ihdr.width * ihdr.height;
  if (pixels > 60_000_000) {
    throw new Error(
      `图片太大：${ihdr.width}×${ihdr.height}（${(pixels / 1e6).toFixed(1)}M 像素），` +
      `超过 60.0M 上限，请先缩小再试。`
    );
  }
  if (idatParts.length === 0) throw new Error('PNG 缺少 IDAT');

  // 合并 IDAT
  let idatLen = 0;
  for (const p of idatParts) idatLen += p.length;
  const idat = new Uint8Array(idatLen);
  let io = 0;
  for (const p of idatParts) { idat.set(p, io); io += p.length; }

  const raw = await zlibInflate(idat);

  const { width, height, colorType } = ihdr;
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  const stride = width * channels;
  const expected = height * (1 + stride);
  if (raw.length < expected) {
    throw new Error(`PNG 数据不完整：期望 ${expected} 字节，实际 ${raw.length}`);
  }

  // 反滤波
  const out = new Uint8Array(height * stride);
  let prevRow = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (1 + stride)];
    const srcOff = y * (1 + stride) + 1;
    const row = out.subarray(y * stride, (y + 1) * stride);
    const cur = raw.subarray(srcOff, srcOff + stride);

    switch (filterType) {
      case 0: // None
        row.set(cur);
        break;
      case 1: // Sub
        for (let i = 0; i < stride; i++) {
          const a = i >= channels ? row[i - channels] : 0;
          row[i] = (cur[i] + a) & 0xff;
        }
        break;
      case 2: // Up
        for (let i = 0; i < stride; i++) row[i] = (cur[i] + prevRow[i]) & 0xff;
        break;
      case 3: // Average
        for (let i = 0; i < stride; i++) {
          const a = i >= channels ? row[i - channels] : 0;
          const b = prevRow[i];
          row[i] = (cur[i] + ((a + b) >> 1)) & 0xff;
        }
        break;
      case 4: // Paeth
        for (let i = 0; i < stride; i++) {
          const a = i >= channels ? row[i - channels] : 0;
          const b = prevRow[i];
          const c = i >= channels ? prevRow[i - channels] : 0;
          row[i] = (cur[i] + paethPredictor(a, b, c)) & 0xff;
        }
        break;
      default:
        throw new Error(`未知的 PNG 滤波类型：${filterType}`);
    }
    prevRow = row;
  }

  // 统一转成 RGBA
  if (colorType === 6) {
    return { width, height, data: new Uint8Array(out) };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const o = i * 4;
    if (colorType === 0) { // 灰度
      const g = out[j];
      rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = 255;
    } else if (colorType === 2) { // RGB
      rgba[o] = out[j]; rgba[o + 1] = out[j + 1]; rgba[o + 2] = out[j + 2]; rgba[o + 3] = 255;
    } else if (colorType === 4) { // 灰度 + alpha
      const g = out[j];
      rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = out[j + 1];
    }
  }
  return { width, height, data: rgba };
}

/** 判断字节流是不是 PNG */
export function isPng(bytes) {
  if (bytes.length < 8) return false;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

/**
 * 解码任意图片：
 *   PNG → 自己解（无损）
 *   其他（JPEG/WebP）→ canvas 解（源本来就有损，不影响承诺）
 */
export async function decodeAnyImage(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (isPng(bytes)) {
    return decodePng(bytes);
  }
  // 非 PNG 走 canvas：JPEG 本身有损，这里的舍入无所谓
  const bitmap = await createImageBitmap(blob, {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const width = bitmap.width;
  const height = bitmap.height;
  if (width * height > 60_000_000) {
    bitmap.close?.();
    throw new Error(`图太大：${width}×${height}，手机端最多约 6000 万像素`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const imgData = ctx.getImageData(0, 0, width, height);
  return { width, height, data: new Uint8Array(imgData.data.buffer) };
}

/**
 * 解码任意图片（旧名字，内部转调新实现）。
 */
export async function decodeImage(blob) {
  return decodeAnyImage(blob);
}

/** 读 PNG 里的 mirage 元数据（纯扫描，不依赖解码） */
export async function readMetaText(bytes) {
  return readTextChunks(bytes);
}

// ─────────────────────── 编码 ───────────────────────

/** 把 RGBA 像素编码成 PNG（可选写入自定义文本 chunk） */
export async function encodePng(width, height, rgba, textMap = null) {
  // IHDR
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type: RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace

  // 原始扫描线（每行前面加一个 filter 字节 0）
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const srcOff = y * stride;
    const dstOff = y * (1 + stride);
    raw[dstOff] = 0;
    raw.set(rgba.subarray(srcOff, srcOff + stride), dstOff + 1);
  }

  const idat = await zlibDeflate(raw);

  const chunks = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
  ];
  // iTXt 放在 IDAT **之后**（和桌面版的 injectTextChunk 一致）。
  // pngjs 对「iTXt 在 IDAT 前」的 PNG 会崩（Cannot read properties of undefined），
  // 虽然 PNG 规范两种顺序都允许。
  if (textMap) {
    for (const [k, v] of Object.entries(textMap)) {
      chunks.push(makeChunk('iTXt', makeItxtData(k, v)));
    }
  }
  chunks.push(makeChunk('IEND', new Uint8Array(0)));

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
