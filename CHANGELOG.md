# 变更记录

## 0.2.1 — 2026-12-09

浏览器版安全与健壮性收口（来自砚审 P1 + 发布前自检）。

**修掉**

- 老浏览器（无 `CompressionStream`）上**静默产出打不开的 PNG**：现在直接报「浏览器太老」，
  不再把未压缩扫描线塞进 IDAT（原来界面还会显示「已混淆」）。
- 损坏 PNG 解压失败时抛出 message 为空的 `TypeError` 且留下未处理 rejection：现在
  `await write/close` 并包成中文错误。
- 解码预算检查发生在解压之后：一张声明 8000×8000 的几百 KB 文件会先吃掉 256MB 内存。
  现在解析完 IHDR 就按 60M 像素上限拒绝。
- 网页端「独立 .key」是单行道（能生成、读不回来）：这一版先只保留「嵌入图片」。
- 同一张 PNG 里重复的 `mirage-tide` iTXt：网页版原来是「最后一个赢」，桌面是「第一个赢」，
  两端会解出不同结果。统一为取第一个。
- L1 被拒时仍提示「会补边」（L1 不补边）；文件名未转义就拼进 innerHTML。
- PWA 图标 404（manifest 用了 `../assets/`，而站点根是 `web/`）。
- 发布前自检抓到的回归：`await writer.write(raw)` 在没人读的情况下会卡在背压上，
  十几 MB 的图直接死锁。改成先接读端再写，并补了会红的回归测试。

**工程**

- `package.json` 补齐 `repository` / `bugs` / `homepage` / `author`；`engines` 提到 Node 20。
- 新增 CI（Node 20/22/24 + 单文件包同步检查 + npm pack 校验）、OpenSSF Scorecard、
  Dependabot、SECURITY、CONTRIBUTING、CODE_OF_CONDUCT、CODEOWNERS、issue/PR 模板。
- 固化 `web/ → docs/` 同步：GitHub Pages 的发布源是 `main /docs`，不同步就等于没发布。
- 新增 6 条浏览器版 PNG 回归测试（`test/web-png.test.js`）。

## 0.2.0 — 2026-12-09

- 浏览器版（PWA + 单文件 HTML），与桌面版共用同一套核心变换，跨端逐像素互解。
