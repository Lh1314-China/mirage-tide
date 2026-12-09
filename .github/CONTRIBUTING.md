# 贡献指南

谢谢愿意改这个项目 (´｡• ᵕ •｡) 下面几条能把来回次数压到最低。

## 本地跑起来

```bash
npm ci          # 或 npm install
npm test        # 50 个用例，约 1.5s
```

网页版是纯静态文件，不需要构建：直接开 `web/index.html`，或：

```bash
npx serve web   # 或任意静态服务器
```

单文件包（`web/dist/mirage-tide.html`）由源码生成，**改了 `web/` 就必须重新生成并一起提交**：

```bash
node web/build-single.mjs
npm run sync:docs     # ← 关键：GitHub Pages 的发布源是 main /docs，不同步就永远不生效
```

CI 会重跑单文件包那一步并 diff——不同步就红。

## 提 PR 前请确认

- [ ] `npm test` 全绿
- [ ] `node --check` 过得了 `web/` 下所有 js
- [ ] 改了 `web/` → 已跑 `node web/build-single.mjs`
- [ ] 新行为带一个**会失败**的测试（先红后绿，而不是"跑一遍没报错"）
- [ ] 没有把图片、密钥、`.env` 提交进来

## 代码地图

| 路径 | 是什么 |
|---|---|
| `src/` | 桌面版核心（纯 Node，无 DOM） |
| `src/core/` | 五档变换与 PRNG —— **网页版是原样复制的同一份文件**，改这里要同步 `web/lib/core/` |
| `web/` | 浏览器版（PNG 自读写 + WebCrypto） |
| `bin/mirage.js` | CLI 入口 |
| `test/` | `node --test` 用例 |
| `审计/` | 外部只读复审报告（砚/允）——发布依据 |

## 约定

- 中文注释可以，但**错误信息要能被人看懂**：说清"哪里错了 + 我该怎么办"。
- 宁可明确失败，也不要静默产出坏文件（这类 bug 是这个项目最怕的）。
- 不引入构建链：网页版保持"源码直接跑"。
