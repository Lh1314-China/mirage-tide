/**
 * 浏览器版 PNG 的回归测试（在 Node 里跑，Node 有同一套 CompressionStream/DecompressionStream）。
 *
 * 这些用例对应 2026-12-09 那轮砚审 + 收口自检抓到的坑：
 *   1. 没有 CompressionStream 时必须报错，不能静默产出坏 PNG
 *   2. 大数据量下 `await writer.write(raw)` 不接读端会背压死锁（小图侥幸能过）
 *   3. 解码要在 inflate 之前按 IHDR 判像素上限
 *   4. 重复 keyword 取第一个（和桌面 png-io.js 一致）
 *   5. 损坏数据要给中文错误，且不产生未处理 rejection
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePng, decodePng, readTextChunks } from '../web/lib/png.js';

function makeRgba(w, h, seed = 1) {
  const buf = new Uint8Array(w * h * 4);
  let s = seed;
  for (let i = 0; i < buf.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = s & 0xff;
  }
  return buf;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  return out; // CRC 留 0：解码端不校验 CRC，够用于这些用例
}

const SIG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('PNG 往返：编→解 逐像素一致', async () => {
  const w = 64, h = 48;
  const rgba = makeRgba(w, h);
  const png = await encodePng(w, h, rgba, { 'mirage-tide': '{"level":1}' });
  const out = await decodePng(png);
  assert.equal(out.width, w);
  assert.equal(out.height, h);
  assert.deepEqual([...out.data], [...rgba]);
});

test('大图编码不会卡在背压死锁上（12MB 原始数据）', async () => {
  const w = 2000, h = 1500;
  const rgba = makeRgba(w, h, 7);
  const started = Date.now();
  // 真死锁会让这个 Promise 永远不 resolve —— 用 race 把它变成一条会红的断言，
  // 而不是把整个测试进程挂住（否则 CI 只会「卡住」，看不出是哪条坏了）。
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('encode deadlocked: backpressure not drained')), 20_000);
  });
  let png;
  try {
    png = await Promise.race([encodePng(w, h, rgba), timeout]);
  } finally {
    clearTimeout(timer);
  }
  const ms = Date.now() - started;
  assert.ok(png.length > 1000, 'should produce a real PNG');
  assert.ok(ms < 20_000, `encode must finish, took ${ms}ms`);
  const out = await decodePng(png);
  assert.equal(out.data.length, rgba.length);
});

test('没有 CompressionStream 时明确报错，而不是返回坏图', async () => {
  const saved = globalThis.CompressionStream;
  // @ts-ignore
  delete globalThis.CompressionStream;
  try {
    await assert.rejects(
      () => encodePng(8, 8, new Uint8Array(8 * 8 * 4)),
      /浏览器太老|CompressionStream/,
    );
  } finally {
    globalThis.CompressionStream = saved;
  }
});

test('解码在 inflate 之前就按 IHDR 拒绝超大图', async () => {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, 9000);
  dv.setUint32(4, 9000);
  ihdr[8] = 8; ihdr[9] = 6;
  const bytes = new Uint8Array([...SIG, ...chunk('IHDR', ihdr), ...chunk('IEND', new Uint8Array(0))]);
  const t0 = Date.now();
  await assert.rejects(() => decodePng(bytes), /图片太大/);
  assert.ok(Date.now() - t0 < 500, 'must reject fast, before inflating');
});

test('重复 keyword 取第一个（和桌面版一致）', () => {
  const enc = new TextEncoder();
  const itxt = (value) => {
    const kw = enc.encode('mirage-tide');
    const parts = [kw, new Uint8Array([0]), new Uint8Array([0]), new Uint8Array([0]), new Uint8Array([0]), new Uint8Array([0]), enc.encode(value)];
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const bytes = new Uint8Array([...SIG, ...chunk('iTXt', itxt('FIRST')), ...chunk('iTXt', itxt('SECOND')), ...chunk('IEND', new Uint8Array(0))]);
  assert.equal(readTextChunks(bytes)['mirage-tide'], 'FIRST');
});

test('损坏的 IDAT 报中文错，且不留未处理 rejection', async () => {
  let unhandled = 0;
  const onUnhandled = () => { unhandled += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const good = await encodePng(16, 16, makeRgba(16, 16));
    const bad = good.slice();
    const at = bad.findIndex((v, k) => v === 0x49 && bad[k + 1] === 0x44 && bad[k + 2] === 0x41 && bad[k + 3] === 0x54);
    for (let k = at + 8; k < at + 14; k++) bad[k] ^= 0xff;
    await assert.rejects(() => decodePng(bad), /PNG 数据损坏/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
