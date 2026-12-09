#!/usr/bin/env node
/**
 * mirage-tide CLI
 *
 * 用法：
 *   mirage obfuscate <输入图> -l <L1..L5> [-p 密码] [-o 输出图] [--key-mode embedded|file]
 *   mirage deobfuscate <混淆图> [-p 密码] [--key .key文件] [-o 输出图]
 *   mirage info <图> [--key .key文件]
 *   mirage levels
 */

import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join, extname, resolve } from 'node:path';
import { obfuscate, deobfuscate, info, LEVELS, describeLevel } from '../src/index.js';

const USAGE = `
潮汐 · mirage —— 可逆图片混淆器（离线，图片不出本机）

用法：
  mirage obfuscate <输入图> -l <档位> [选项]
  mirage deobfuscate <混淆图> [选项]
  mirage info <图> [选项]
  mirage levels

档位：
  L1  A 像素置换           仅打乱位置，能看出轮廓（变换环节最慢，别用它求快）
  L2  B Arnold 变换        补成正方形后置乱，马赛克纹理
  L3  C 分块打乱           切块重排，变换最快
  L4  C+D 分块 + 混沌异或  块重排后再逐字节 XOR
  L5  B+D Arnold + 混沌异或 双层，完全噪声，最高档

选项：
  -l, --level <L1..L5>     混淆档位（obfuscate 必需）
  -p, --password <密码>    密码；不给则用随机种子（随机种子必须靠元数据或 .key 还原）
  -o, --output <路径>      输出路径
      --key-mode <mode>    embedded（默认，元数据嵌进 PNG）| file（单独 .key 文件）
      --key <路径>         deobfuscate/info 时读 .key 文件
      --max-pixels <n>     像素上限，默认 50000000（5000 万）
      --force              输出文件已存在时允许覆盖
      --force-in-place     允许输出路径等于输入（会覆盖原图，谨慎）
  -h, --help               显示帮助

示例：
  mirage obfuscate 照片.png -l L5 -p "我的密码"
  mirage deobfuscate 照片.obf.png -p "我的密码"
  mirage info 照片.obf.png
  mirage obfuscate 照片.jpg -l L3 --key-mode file
  mirage deobfuscate 照片.obf.png --key 照片.obf.key.json
`;

function fail(msg) {
  console.error('错误：' + msg);
  process.exitCode = 1;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        level: { type: 'string', short: 'l' },
        password: { type: 'string', short: 'p' },
        output: { type: 'string', short: 'o' },
        'key-mode': { type: 'string' },
        key: { type: 'string' },
        force: { type: 'boolean' },
        'force-in-place': { type: 'boolean' },
        'max-pixels': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    return fail(e.message);
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    console.log(USAGE);
    return;
  }

  const cmd = positionals[0];
  const inputPath = positionals[1];

  if (cmd === 'levels') {
    for (const lv of LEVELS) console.log(`${lv}  ${describeLevel(lv)}`);
    return;
  }

  if (!['obfuscate', 'deobfuscate', 'info'].includes(cmd)) {
    return fail(`未知命令：${cmd}（可选 obfuscate / deobfuscate / info / levels）`);
  }
  if (!inputPath) return fail('缺少输入文件路径');
  if (!existsSync(inputPath)) return fail(`找不到文件：${inputPath}`);
  if (!statSync(inputPath).isFile()) return fail(`不是文件：${inputPath}`);

  const input = readFileSync(inputPath);

  if (cmd === 'obfuscate') {
    const level = values.level;
    if (!level) return fail('obfuscate 必须用 -l 指定档位（L1..L5）');
    if (!LEVELS.includes(level)) return fail(`非法档位：${level}（可选 ${LEVELS.join('/')}）`);
    const keyMode = values['key-mode'] || 'embedded';
    if (!['embedded', 'file'].includes(keyMode)) return fail(`非法 --key-mode：${keyMode}`);

    const outPath = values.output || defaultObfPath(inputPath);
    if (!guardOutput(inputPath, outPath, values)) return;
    const res = obfuscate({ input, level, password: values.password, keyMode, maxPixels: parseMaxPixels(values['max-pixels']) });
    writeFileSync(outPath, res.png);
    console.log(`已混淆：${outPath}`);
    console.log(`  档位：${level} ${describeLevel(level)}`);
    console.log(`  尺寸：${res.origW}x${res.origH} → ${res.width}x${res.height}（补边）`);
    console.log(`  密钥：${res.meta.seedMode === 'password' ? '密码模式（盐已嵌入）' : '随机种子'}`);

    if (keyMode === 'file') {
      const keyPath = outPath.replace(/\.png$/i, '') + '.key.json';
      writeFileSync(keyPath, JSON.stringify(res.meta, null, 2), 'utf8');
      console.log(`  密钥文件：${keyPath}`);
      console.log('  ⚠️  .key 文件丢了这张图就还原不了，请和图片一起保管');
    } else {
      console.log('  元数据已嵌入 PNG（iTXt 块）');
    }
    return;
  }

  if (cmd === 'deobfuscate') {
    const meta = readKeyIfAny(values.key, inputPath);
    const outPath = values.output || defaultRestoredPath(inputPath);
    if (!guardOutput(inputPath, outPath, values)) return;
    const res = deobfuscate({ input, password: values.password, meta, maxPixels: parseMaxPixels(values['max-pixels']) });
    writeFileSync(outPath, res.png);
    console.log(`已还原：${outPath}`);
    console.log(`  尺寸：${res.width}x${res.height}`);
    return;
  }

  // info
  {
    const meta = readKeyIfAny(values.key, inputPath);
    const inf = info({ input, meta });
    if (!inf.found) {
      return fail('这张图里没有 mirage 元数据（也没给 --key）');
    }
    console.log(`文件：${basename(inputPath)}`);
    console.log(`  档位：${inf.level} ${inf.levelName}`);
    console.log(`  尺寸：${inf.obfWidth}x${inf.obfHeight}（混淆后）→ 原 ${inf.origWidth}x${inf.origHeight}`);
    console.log(`  密钥：${inf.keyMode}`);
    console.log(`  创建：${inf.createdAt}`);
    return;
  }
}

function readKeyIfAny(keyPath, inputPath) {
  if (keyPath) {
    if (!existsSync(keyPath)) {
      fail(`找不到密钥文件：${keyPath}`);
      // 直接退出（砚审复审 3.2）：原来只设 exitCode 然后 return null，
      // 调用方会退回用图里内嵌的元数据继续跑，造成「exit=1 但文件已生成」。
      process.exit(1);
    }
    try {
      return JSON.parse(readFileSync(keyPath, 'utf8'));
    } catch {
      fail(`密钥文件不是合法 JSON：${keyPath}`);
      process.exit(1);
    }
  }
  // 没给 --key 时，尝试同名 .key.json
  const guess = inputPath.replace(/\.png$/i, '') + '.key.json';
  if (existsSync(guess)) {
    console.error(`（自动读取同名密钥文件：${guess}）`);
    try {
      return JSON.parse(readFileSync(guess, 'utf8'));
    } catch {
      fail(`密钥文件不是合法 JSON：${guess}`);
      process.exit(1);
    }
  }
  return null;
}

/**
 * 输出路径的两道闸（修 P0-1）：
 *   1. 输出 == 输入 → 拒绝（覆盖输入 = 可逆性归零，必须 --force-in-place）
 *   2. 输出已存在 → 拒绝（--force 放行）
 * 返回 true 表示可以继续写。
 */
function guardOutput(inputPath, outPath, values) {
  // 大小写归一（砚审复审 P0-1 残留）：Windows 和 macOS 默认大小写不敏感，
  // 所以 a.png 和 A.PNG 是同一个文件，不归一就能用 --force 绕过第一道闸。
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const norm = (p) => {
    const r = resolve(p);
    return caseInsensitive ? r.toLowerCase() : r;
  };
  const a = norm(inputPath);
  const b = norm(outPath);
  if (a === b && !values['force-in-place']) {
    fail(
      `输出路径和输入相同（${outPath}）——这会覆盖原文件，让这张图永久无法还原。\n` +
      `如果确实要原地覆盖，加 --force-in-place。`
    );
    return false;
  }
  if (existsSync(outPath) && !values.force && !values['force-in-place']) {
    fail(`输出文件已存在：${outPath}\n覆盖请加 --force。`);
    return false;
  }
  return true;
}

function parseMaxPixels(v) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) {
    fail(`--max-pixels 必须是正数，收到：${v}`);
    process.exit(1);
  }
  return Math.max(1, Math.floor(n));
}

function defaultObfPath(p) {
  const dir = dirname(p);
  const base = basename(p, extname(p));
  return join(dir, `${base}.obf.png`);
}

function defaultRestoredPath(p) {
  const dir = dirname(p);
  const base = basename(p, extname(p)).replace(/\.obf$/i, '');
  return join(dir, `${base}.restored.png`);
}

// 整体包一层 try/catch（砚审 P1-2）：业务异常统一变成单行「错误：xxx」，
// 不再把 Node 堆栈和百分号编码的路径糊到用户脸上。
try {
  main();
} catch (e) {
  if (e && e.code === 'ENOENT') {
    // 砚审复审 P2-5：输出目录不存在时给中文提示，而不是 Node 原文
    fail(`输出路径不可用（目录不存在或不可写）：${e.path || ''}`);
  } else {
    fail(e && e.message ? e.message : String(e));
  }
}
