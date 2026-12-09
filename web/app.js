/**
 * 浏览器版 UI 逻辑。
 * 所有图片处理都在本机做——不上传任何东西。
 */

import { obfuscate, deobfuscate, info, paddedPixels } from './lib/mirage.js';

const $ = (id) => document.getElementById(id);

const state = {
  file: null,
  fileName: '',
  level: 'L5',
  keyMode: 'embedded',
  meta: null,
  busy: false,
};

const picker = $('picker');
const fileInput = $('fileInput');
const previewImg = $('previewImg');
const previewBox = $('preview');
const panel = $('panel');
const progress = $('progress');

// ───────────────── 选图 ─────────────────

fileInput.addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) await loadFile(f);
});

picker.addEventListener('dragover', (e) => { e.preventDefault(); picker.classList.add('drag'); });
picker.addEventListener('dragleave', () => picker.classList.remove('drag'));
picker.addEventListener('drop', async (e) => {
  e.preventDefault();
  picker.classList.remove('drag');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) await loadFile(f);
});

async function loadFile(file) {
  state.file = file;
  state.fileName = file.name;

  // 预览
  const url = URL.createObjectURL(file);
  previewImg.onload = () => URL.revokeObjectURL(url);
  previewImg.src = url;
  picker.hidden = true;
  previewBox.hidden = false;
  panel.hidden = false;
  $('result').hidden = true;

  // 读元数据（判断是不是已经混淆过的图）
  try {
    state.meta = await info(file);
  } catch {
    state.meta = null;
  }
  updateBadge();
  updateButtons();

  // 大图提醒
  const img = previewImg;
  img.onload = () => {
    const px = img.naturalWidth * img.naturalHeight;
    if (px > 20_000_000) {
      setResult('ok', `<div class="row"><span>提示</span><span>这张图 ${(px / 1e6).toFixed(0)}M 像素，手机处理可能要等十几秒</span></div>`);
    }
  };
}

function updateBadge() {
  const b = $('badge');
  if (!state.file) {
    b.textContent = '未选图';
    b.className = 'badge';
  } else if (state.meta) {
    b.textContent = `已混淆 · ${state.meta.level} · 可还原`;
    b.className = 'badge on';
  } else {
    b.textContent = '普通图片';
    b.className = 'badge';
  }
}

function updateButtons() {
  const has = !!state.file;
  $('btnObf').disabled = !has || state.busy;
  // 只有带 mirage 元数据的图才能「还原」
  $('btnDeobf').disabled = !has || state.busy || !state.meta;
}

// ───────────────── 档位 ─────────────────

$('levels').addEventListener('click', (e) => {
  const btn = e.target.closest('.level');
  if (!btn) return;
  document.querySelectorAll('.level').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  state.level = btn.dataset.level;
});

// ───────────────── 密钥模式 ─────────────────

$('keyMode').addEventListener('click', (e) => {
  const btn = e.target.closest('.seg');
  if (!btn) return;
  document.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  state.keyMode = btn.dataset.mode;
  $('keyHint').textContent = state.keyMode === 'embedded'
    ? '元数据写进 PNG，图自带全部信息'
    : '图里什么都不留；.key 文件丢了就永久还原不了';
});

// ───────────────── 混淆 / 还原 ─────────────────

$('btnObf').addEventListener('click', () => run(obfuscate));
$('btnDeobf').addEventListener('click', () => run(deobfuscate));

async function run(fn) {
  if (!state.file || state.busy) return;
  setBusy(true);
  setProgress('正在读取图片…');

  const t0 = performance.now();
  try {
    const isObf = fn === obfuscate;

    if (isObf) {
      // 提前算一下补边后的尺寸，给用户一个心理预期
      const pad = paddedPixels(previewImg.naturalWidth, previewImg.naturalHeight, state.level);
      setProgress(`正在${state.level}混淆…（${(pad / 1e6).toFixed(1)}M 像素）`);
    } else {
      setProgress('正在还原…');
    }

    // 让浏览器有机会把进度文字画出来
    await new Promise((r) => setTimeout(r, 20));

    const res = isObf
      // 2026-12-09 砚审 P1-4：网页端只走嵌入模式。
      // 「独立 .key」能生成、但这一版 UI 读不回来（刷新后连按钮都是灰的），
      // 手机上等于单行道。宁可先不给，也不要让界面承诺做不到的事。
      ? await obfuscate({ file: state.file, level: state.level, password: $('password').value, keyMode: 'embedded' })
      : await deobfuscate({ file: state.file, password: $('password').value });

    const ms = Math.round(performance.now() - t0);
    const blob = new Blob([res.png], { type: 'image/png' });
    const baseName = state.fileName.replace(/\.[^.]+$/, '').replace(/\.混淆$/, '');
    const outName = isObf ? `${baseName}.混淆.png` : `${baseName}.还原.png`;
    // 2026-12-09 砚审 P2-3.7：文件名是用户给的，拼进 innerHTML（含 download 属性）
    // 之前没转义——带引号会破坏属性、带 < 会破坏布局。这里统一转义后用 safeName。
    const safeName = escapeHtml(outName);

    // 更新预览
    const url = URL.createObjectURL(blob);
    previewImg.onload = () => URL.revokeObjectURL(url);
    previewImg.src = url;

    // 结果卡
    if (isObf) {
      setResult('ok', `
        <div class="row"><span>已混淆</span><span>${safeName}</span></div>
        <div class="row"><span>档位</span><span>${res.level}${res.keyMode === 'file' ? ' · 独立 .key' : ''}</span></div>
        <div class="row"><span>尺寸</span><span>${res.origW}×${res.origH} → ${res.width}×${res.height}</span></div>
        <div class="row"><span>耗时</span><span>${(ms / 1000).toFixed(1)}s</span></div>
        <div class="row"><span>大小</span><span>${(blob.size / 1024 / 1024).toFixed(1)} MB</span></div>
        ${res.keyMode === 'file' ? '<div class="row"><span>提醒</span><span>记得把 .key 文件一起保存</span></div>' : ''}
        <a class="btn-download" download="${safeName}" href="${url}">保存混淆图</a>
      `);
      // 更新状态：现在这张是 mirage 图了
      state.meta = res.meta;
      state.file = new File([blob], outName, { type: 'image/png' });
      state.fileName = outName;
    } else {
      setResult('ok', `
        <div class="row"><span>已还原</span><span>${safeName}</span></div>
        <div class="row"><span>尺寸</span><span>${res.width}×${res.height}</span></div>
        <div class="row"><span>耗时</span><span>${(ms / 1000).toFixed(1)}s</span></div>
        <div class="row"><span>大小</span><span>${(blob.size / 1024 / 1024).toFixed(1)} MB</span></div>
        <a class="btn-download" download="${safeName}" href="${url}">保存还原图</a>
      `);
      state.meta = null;
      state.file = new File([blob], outName, { type: 'image/png' });
      state.fileName = outName;
    }

    // .key 文件模式：额外给一个下载
    if (isObf && res.keyMode === 'file' && res.meta) {
      const keyBlob = new Blob([JSON.stringify(res.meta, null, 2)], { type: 'application/json' });
      const keyUrl = URL.createObjectURL(keyBlob);
      const keyName = `${baseName}.混淆.key.json`;
      const a = document.createElement('a');
      a.className = 'btn-download';
      a.download = keyName;
      a.href = keyUrl;
      a.textContent = '保存 .key 文件';
      a.style.background = 'rgba(255,255,255,0.1)';
      a.style.color = 'var(--text)';
      a.style.marginTop = '8px';
      $('result').appendChild(a);
    }

    updateBadge();
  } catch (e) {
    setResult('err', `<div style="color:var(--err);font-weight:600;margin-bottom:6px">出错了</div><div>${escapeHtml(e.message || String(e))}</div>`);
  } finally {
    setBusy(false);
    progress.hidden = true;
  }
}

// ───────────────── 辅助 ─────────────────

function setBusy(b) {
  state.busy = b;
  progress.hidden = !b;
  updateButtons();
}

function setProgress(text) {
  progress.hidden = false;
  $('progressText').textContent = text;
}

function setResult(kind, html) {
  const el = $('result');
  el.hidden = false;
  el.className = 'result' + (kind ? ' ' + kind : '');
  el.innerHTML = html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ───────────────── PWA ─────────────────

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 单文件版没有 sw，忽略 */ });
  });
}

// ───────────────── 自测模式（URL 带 #selftest） ─────────────────
// 单文件分发时没法自动化点「选图片」，所以留一个能在页面里跑的验证入口。

if (location.hash === '#selftest') {
  (async () => {
    const { decodePng, encodePng } = await import('./lib/png.js').catch(() => ({}));
    // 单文件版没有独立模块可 import，直接用全局注入的 API
    const logs = [];
    const ok = (b, s) => logs.push((b ? '✓ ' : '✗ ') + s);
    try {
      const W = 32, H = 24;
      const rgba = new Uint8Array(W * H * 4);
      for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 13) & 0xff;
      // 这里的 encodePng/decodePng 由 build-single 注入到 window.__mirageTest
      const api = window.__mirageTest;
      if (!api) throw new Error('自测 API 未注入（正常页面可忽略）');
      const png = await api.encodePng(W, H, rgba, { t: '自测中文' });
      const back = await api.decodePng(png);
      let same = back.width === W && back.height === H;
      if (same) for (let i = 0; i < rgba.length; i++) if (rgba[i] !== back.data[i]) { same = false; break; }
      ok(same, 'PNG 编解码往返');
      for (const lv of ['L1','L2','L3','L4','L5']) {
        const enc = await obfuscate({ file: new Blob([png], { type: 'image/png' }), level: lv, password: '自测' });
        const dec = await deobfuscate({ file: new Blob([enc.png], { type: 'image/png' }), password: '自测' });
        const out = await api.decodePng(dec.png);
        let s2 = out.width === W && out.height === H;
        if (s2) for (let i = 0; i < rgba.length; i++) if (rgba[i] !== out.data[i]) { s2 = false; break; }
        ok(s2, `${lv} 混淆→还原`);
      }
    } catch (e) {
      logs.push('✗ 自测出错: ' + e.message);
    }
    document.body.innerHTML = '<pre style="padding:20px;font-family:monospace;color:#e8eefc;background:#0a1020;white-space:pre-wrap">'
      + '潮汐 mirage · 自测\n\n' + logs.join('\n') + '</pre>';
  })();
}
