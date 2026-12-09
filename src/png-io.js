/**
 * 图片读写 —— 纯 JS，无原生依赖，跨平台。
 *
 * 为什么自己实现 tEXt/iTXt？
 *   pngjs 的 `png.text` 只用于解析，`PNG.sync.write` **不会**把它写回文件，
 *   读回来也拿不到。实测：写 `png.text` 后解码，`back.text === undefined`。
 *   所以元数据读写必须自己走 PNG chunk 层。
 *
 * 为什么用 iTXt 而不是 tEXt？
 *   tEXt 只支持 Latin-1，中文会乱码；iTXt 支持 UTF-8。
 *
 * 为什么输出强制 PNG？
 *   JPEG 有损：混淆后的像素存成 JPEG 再读回，像素已变，解混淆必然失真。
 */

import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

// ───────────────────────────── PNG chunk 基础 ─────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function writeU32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

/** 遍历 PNG chunk，yield { type, dataStart, dataLen, totalLen, offset } */
function* iterateChunks(buf) {
  let off = 8; // 跳过 8 字节签名
  while (off + 12 <= buf.length) {
    const len = readU32(buf, off);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    yield { type, offset: off, dataStart: off + 8, dataLen: len, totalLen: 12 + len };
    if (type === 'IEND') return;
    off += 12 + len;
  }
}

/** 从 PNG 字节里读一个 iTXt/tEXt 块的值；找不到返回 null */
export function readTextChunk(buf, keyword) {
  const kwBytes = new TextEncoder().encode(keyword);
  for (const c of iterateChunks(buf)) {
    if (c.type !== 'iTXt' && c.type !== 'tEXt') continue;
    const data = buf.subarray(c.dataStart, c.dataStart + c.dataLen);
    // keyword 以 0 结尾
    let z = data.indexOf(0);
    if (z < 0) continue;
    const kw = data.subarray(0, z);
    if (kw.length !== kwBytes.length) continue;
    let same = true;
    for (let i = 0; i < kw.length; i++) if (kw[i] !== kwBytes[i]) { same = false; break; }
    if (!same) continue;

    if (c.type === 'tEXt') {
      return new TextDecoder('latin1').decode(data.subarray(z + 1));
    }
    // iTXt: keyword\0 compFlag(1) compMethod(1) langTag\0 translatedKeyword\0 text
    let p = z + 1;
    const compFlag = data[p];
    const compMethod = data[p + 1];
    p += 2;
    const langEnd = data.indexOf(0, p);
    if (langEnd < 0) continue;
    p = langEnd + 1;
    const transEnd = data.indexOf(0, p);
    if (transEnd < 0) continue;
    p = transEnd + 1;
    const textBytes = data.subarray(p);
    if (compFlag === 1) {
      // 我们用 compMethod=0（不压缩）；遇到压缩块直接跳过
      continue;
    }
    return new TextDecoder('utf-8').decode(textBytes);
  }
  return null;
}

/**
 * 往 PNG 里插入一个 iTXt 块（不压缩），位置在 IEND 之前。
 * 返回新 Uint8Array，不改原 buffer。
 */
export function injectTextChunk(buf, keyword, value) {
  const kw = new TextEncoder().encode(keyword);
  const val = new TextEncoder().encode(value);
  // iTXt data: keyword\0 compFlag(0) compMethod(0) langTag\0 translatedKeyword\0 text
  const dataLen = kw.length + 1 + 1 + 1 + 1 + 1 + val.length;
  const chunkLen = 12 + dataLen;
  const chunk = new Uint8Array(chunkLen);
  writeU32(chunk, 0, dataLen);
  chunk[4] = 0x69; // 'i'
  chunk[5] = 0x54; // 'T'
  chunk[6] = 0x58; // 'X'
  chunk[7] = 0x74; // 't'
  let p = 8;
  chunk.set(kw, p); p += kw.length;
  chunk[p++] = 0; // keyword 结尾
  chunk[p++] = 0; // compFlag = 不压缩
  chunk[p++] = 0; // compMethod = 0
  chunk[p++] = 0; // langTag 为空，直接结尾 0
  chunk[p++] = 0; // translatedKeyword 为空，直接结尾 0
  chunk.set(val, p); p += val.length;
  writeU32(chunk, p, crc32(chunk.subarray(4, p)));

  // 找 IEND 位置
  let iendOff = -1;
  for (const c of iterateChunks(buf)) {
    if (c.type === 'IEND') { iendOff = c.offset; break; }
  }
  if (iendOff < 0) throw new Error('PNG 缺少 IEND 块');

  const out = new Uint8Array(buf.length + chunkLen);
  out.set(buf.subarray(0, iendOff), 0);
  out.set(chunk, iendOff);
  out.set(buf.subarray(iendOff), iendOff + chunkLen);
  return out;
}

// ───────────────────────────── 图片解码 / 编码 ─────────────────────────────

/** 读 PNG 头的 bitDepth（IHDR 第 9 字节：8 签名 + 4 长度 + 4 类型 + 4 宽 + 4 高） */
function readPngBitDepth(buf) {
  if (buf.length < 26) return null;
  // 确认 IHDR 类型（偏移 12..16）
  if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) return null;
  return buf[24];
}

/** 读图，返回 { width, height, data: Uint8Array(RGBA), text: {keyword: value} } */
export function decodeImage(buf) {
  if (isPng(buf)) {
    // pngjs 的 format-normaliser 会把 16-bit 静默降成 8-bit（v/65535*255），
    // 这会让"逐像素一致"的承诺悄悄失效。所以这里显式拒绝非 8-bit。
    const bitDepth = readPngBitDepth(buf);
    if (bitDepth !== null && bitDepth !== 8) {
      throw new Error(
        `不支持 ${bitDepth}-bit PNG：本工具的所有变换都按 8-bit RGBA 定义，16-bit 会被静默降位。` +
        `请先用图像工具转成 8-bit PNG 再试。`
      );
    }
    // pngjs 的 parser 内部用 Buffer 方法（readUInt32BE），必须转 Buffer
    const pngBuf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    const png = PNG.sync.read(pngBuf);
    const text = {};
    // 同时从 chunk 层读元数据（pngjs 的 text 不可靠）
    const v = readTextChunk(buf, 'mirage-tide');
    if (v !== null) text['mirage-tide'] = v;
    return {
      width: png.width,
      height: png.height,
      data: new Uint8Array(png.data),
      text,
    };
  }
  if (isJpeg(buf)) {
    const raw = jpeg.decode(buf, { useTArray: true });
    return { width: raw.width, height: raw.height, data: new Uint8Array(raw.data), text: {} };
  }
  throw new Error('只支持 PNG / JPEG 输入（输出会统一转成 PNG）');
}

/**
 * 编码成 PNG。text 里的键值会用 iTXt 块写入。
 */
export function encodePng(img, text = {}) {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  let out = new Uint8Array(PNG.sync.write(png, { deflateLevel: 6 }));
  for (const [k, v] of Object.entries(text)) {
    out = injectTextChunk(out, k, String(v));
  }
  return out;
}

function isPng(buf) {
  return buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

function isJpeg(buf) {
  return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}
