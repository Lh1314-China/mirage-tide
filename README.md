<p align="center">
  <img src="assets/icon-512.png" width="180" alt="潮汐 mirage" />
</p>

<h1 align="center">潮汐 · mirage</h1>

<p align="center">可逆图片混淆器。五档变换，离线运行，图片不出本机。</p>

<p align="center">
  <a href="https://github.com/Lh1314-China/mirage-tide/actions/workflows/ci.yml"><img src="https://github.com/Lh1314-China/mirage-tide/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://securityscorecards.dev/viewer/?uri=github.com/Lh1314-China/mirage-tide"><img src="https://api.securityscorecards.dev/projects/github.com/Lh1314-China/mirage-tide/badge" alt="OpenSSF Scorecard" /></a>
  <a href="https://www.npmjs.com/package/mirage-tide"><img src="https://img.shields.io/npm/v/mirage-tide" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/mirage-tide"><img src="https://img.shields.io/npm/dm/mirage-tide" alt="npm downloads" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen" alt="node" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="license" />
</p>

**mirage** 把一张图变成看不出内容的样子，再用同一把钥匙还原回来——**逐像素一致**。

```bash
# 混淆
mirage obfuscate 照片.png -l L5 -p "我的密码"

# 还原
mirage deobfuscate 照片.obf.png -p "我的密码"

# 看这张图用了什么
mirage info 照片.obf.png
```

---

## 特性

- **五档混淆**，从「看着像马赛克」到「完全是噪声」
- **完全可逆**：还原后与原图**逐像素相同**（PNG 无损前提下）
- **离线**：不调用任何 API、不上传任何图片、不发任何请求——**装完就能拔网线用**
- **图片不出本机**：全程只在你硬盘上处理
- **两种元数据模式**：嵌进 PNG，或独立的 `.key` 文件
- **纯 JS**：无原生依赖，Windows / macOS / Linux 都能跑

## 五档说明

| 档位 | 名字 | 做法 | 效果 | 1000×1000 耗时 |
|---|---|---|---|---|
| **L1** | A 像素置换 | 用 Fisher-Yates 打乱所有像素位置 | 能看出轮廓 | ~44ms |
| **L2** | B Arnold 变换 | 补成正方形后做猫脸变换（矩阵快速幂） | 马赛克纹理 | ~33ms |
| **L3** | C 分块打乱 | 切 16×16 块后随机重排 | 大色块还在 | ~13ms |
| **L4** | C+D 分块 + 混沌异或 | 块重排后再逐字节 XOR | 难辨 | ~23ms |
| **L5** | B+D Arnold + 混沌异或 | Arnold 后再 XOR，双层 | **完全噪声** | ~46ms |

## 安装

### 🌐 网页版（手机/电脑都能用，零安装）

**打开就能用：https://Lh1314-China.github.io/mirage-tide/**

- 手机浏览器打开 → 菜单「添加到主屏幕」→ 桌面上多一个图标，点开像 App
- 电脑浏览器直接打开
- **图片只在本机处理，不上传任何服务器**
- 网页版只提供「嵌入图片」一种模式；想用独立的 `.key` 文件，请用命令行版（网页端读不回 `.key`，这一版先不给入口）

或者下载**单文件版**（64 KB，双击就能开，完全离线）：

**[↓ mirage-tide-single.html](https://github.com/Lh1314-China/mirage-tide/releases/latest/download/mirage-tide-single.html)**

发给朋友、存 U 盘、断网都能用。

### 桌面版（Windows，双击就能用）

不碰命令行的话，下安装包：

**[↓ 潮汐 mirage Setup 0.2.0.exe](https://github.com/Lh1314-China/mirage-tide/releases/download/v0.2.0/mirage-tide-Setup-0.2.0.exe)**（116 MB）

装完开始菜单和桌面会有快捷方式。拖图进去 → 选档位 → 输密码 → 点「混淆」。

> 桌面版、网页版、单文件版跑的是**同一套核心代码**，混淆出来的图可以互相还原。

### 命令行版

```bash
npm install -g mirage-tide
```

或者不装，直接跑：

```bash
npx mirage-tide obfuscate 照片.png -l L3 -p "密码"
```

## 用法

### 混淆

```bash
mirage obfuscate <输入图> -l <档位> [选项]

选项：
  -l, --level <L1..L5>   档位（必填）
  -p, --password <密码>  用密码派生密钥
  -o, --output <路径>    输出路径（默认 <原名>.obf.png）
      --key-mode <mode>  embedded（默认）| file
```

例子：

```bash
# 最高档 + 密码
mirage obfuscate 照片.png -l L5 -p "我的密码"

# 轻度混淆，不用密码（随机种子）
mirage obfuscate 照片.jpg -l L3

# 元数据存独立文件（图里什么都不留）
mirage obfuscate 照片.png -l L4 --key-mode file
```

### 还原

```bash
mirage deobfuscate <混淆图> [-p 密码] [--key .key文件] [-o 输出]

# 密码模式
mirage deobfuscate 照片.obf.png -p "我的密码"

# 独立 key 文件模式
mirage deobfuscate 照片.obf.png --key 照片.obf.key.json
```

### 查看信息

```bash
mirage info 照片.obf.png
```

输出：

```
文件：照片.obf.png
  档位：L5 B+D Arnold + 混沌异或
  尺寸：2000x2000（混淆后）→ 原 1920x1080
  密钥：password(embedded salt)
  创建：2026-12-09T06:31:32.886Z
```

### 列出档位

```bash
mirage levels
```

## 原理：可逆性从哪来

混淆图不是"加密成乱码"，而是**可逆的变换**。每一种变换都有严格的逆：

| 变换 | 为什么可逆 |
|---|---|
| A 像素置换 | 置换有逆置换；同种子生成同一张置换表 |
| B Arnold | `[[1,1],[1,2]]` 的逆是 `[[2,-1],[-1,1]]`，模 N 下精确可逆 |
| C 分块打乱 | 块置换有逆置换 |
| D 混沌异或 | `A XOR B XOR B = A` |

**关键设计**：
- 每个变换步骤用**独立派生**的随机流（`SHA256(seed \| tag)`），正逆变换精确对齐
- 密钥不是"随机数"，而是 `PBKDF2(密码, 盐, 20万次)` 派生的 32 字节——同一个密码永远得到同一个结果
- 每个图的**盐都是新的**，同一密码在不同图里派生出不同种子

## 安全说明（请认真读）

**mirage 是「混淆」，不是「军事级加密」。**

- 没有密码时用随机种子：种子存在元数据里，拿到图的人**能解开**
- 有密码时：密码防护是 `PBKDF2 20 万次`，抗暴力但不是不可能被爆破
- 元数据里**有盐**（这是正常且必要的），但**没有密码、没有派生后的种子**
- 如果选择 `--key-mode file`，图里**没有元数据**，但 `.key` 文件丢了就**永远还原不了**

**它适合**：把图发给别人但不想让人一眼看懂、临时遮一下、自己留档。
**它不适合**：保护真正机密的东西——那应该用 AES-GCM 之类的真加密。

## 传给朋友之前，先想清楚一件事

**「密码留空」不等于「没设保护」，而是「谁拿到图，谁都能解」。**

| 你填的密码 | 发给朋友之后会发生什么 |
|---|---|
| **留空**（随机种子模式） | 种子存在图里，朋友**不需要密码**，直接还原就能看。方便——但**任何人**拿到这张图都能解 |
| **设了密码** | 朋友必须知道**同一个密码**才能还原。不知道密码的人，打开只看到噪声 |

两种都支持，选哪个取决于你想要什么：

- 「我想让他打开就能看，不用我额外再说什么」→ **密码留空**
- 「只有知道密码的人能看」→ **设密码**，再通过**另一个渠道**（微信 / 口头 / 短信）把密码告诉他

> **一个容易误会的地方**：嵌进图里的是**盐**（salt），不是密码。盐用于防止「彩虹表」批量猜密码，知道盐也推不出密码。所以密码一定要另外告诉对方——这正是「加密传递」能成立的原因：**图走公开渠道（微信、邮件、网盘），密码走私下渠道，两条线分开**。

## 性能

4000×3000（1200 万像素）。**「变换」和「PNG 编码」分开计**——只报变换数字会误导，PNG 编码往往是主因：

| 档 | 变换 | PNG 编码 | 合计（混淆+还原，含末次编码） |
|---|---|---|---|
| L1 | ~1.4s | ~2.7s | ~8.6s |
| L2 | ~1.8s | ~3.5s | ~7.0s |
| L3 | ~0.3s | ~2.8s | ~3.3s |
| L4 | ~0.6s | ~2.9s | ~4.1s |
| L5 | ~1.9s | ~3.6s | ~7.5s |

**这个表用的是随机噪声图（最坏情况）**——deflate 对随机数据几乎压不动。真实照片的编码会快很多（大色块能压），所以同一张图在真机上通常比表里快。

两点反直觉的地方：

1. **L1 的变换是最慢的**（1200 万次随机散射写，缓存全 miss），只是它的编码恰好不最贵。
2. **L3/L4 的变换极快但编码不便宜**——因为它们的输出也是高熵数据。

L2/L5 用**矩阵快速幂**把「迭代 N 次扫 N 遍图」压成「算一次 A^N，扫一遍图」，比朴素实现快 10~16 倍。

跑 `npm run bench` 可以在自己机器上重测（数字会因机器差异浮动）。

## 限制

- **元数据 v2 不向下兼容**：0.2.0 起元数据升到 v2（强制带 sizeCheck）。**0.1.x 生成的 `.obf.png` 需要旧版工具才能还原**；用 0.2.0 打开会报「元数据版本不支持：1（当前 2）」。这是为了让「删掉 sizeCheck 就能绕过校验」这条路彻底关掉。
- **只输出 PNG**：JPEG 是有损的，混淆后的像素存 JPEG 再读回来已经变了，解混淆必然失真。所以输入可以是 JPEG，输出**只能**是 PNG。
- **JPEG 输入的「逐像素一致」**：保证的是「与解码后的像素一致」，不是「与文件字节一致」——JPEG 本身有损，解码一次就已经不是原始数据了。
- **不支持 16-bit PNG**：pngjs 会把 16-bit 静默降成 8-bit，那会让「逐像素一致」悄悄失效。工具会直接报错，请先转成 8-bit。
- **像素上限 5000 万**：超过会需要数 GB 内存，工具会拒绝并提示先缩小。
- **补边**：L2 补成正方形、L3/L4 补成 16 的整数倍，混淆后图会变大一点，还原时裁回原尺寸。
- **同档同密码 ≠ 同结果**：每张图的盐是随机的，所以同一张图混淆两次结果不同（但都能用同一密码还原）。
- **`-o` 有保护**：输出路径等于输入、或输出文件已存在，默认拒绝；确需覆盖加 `--force`（原地覆盖加 `--force-in-place`）。这条是为了防止「把可逆性一键清零」。

## 开发

```bash
npm install
npm test        # 50 个测试：可逆性、确定性、元数据、端到端
npm run bench   # 性能基准（变换 / 编码分开计）
```

## License

MIT
