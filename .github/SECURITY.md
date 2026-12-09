# 安全策略

## 支持的版本

修安全问题时只处理最新发布版（npm 上的 `latest`）与 `main` 分支。

| 版本 | 是否提供安全修复 |
|---|---|
| 最新 minor/patch | ✅ |
| 更早的版本 | ❌ 建议先升级 |

## 怎么报告漏洞

**请不要开公开 issue。** 用 GitHub 的私密渠道：

1. 打开 <https://github.com/Lh1314-China/mirage-tide/security/advisories/new>
2. 写清：影响版本、复现步骤、你期望的结果 vs 实际结果
3. 如果能给出一个最小的 PNG / 命令，会快很多

也可以在仓库的 **Security → Report a vulnerability** 里提。

我们会在 7 天内回第一封信；确认是问题之后，修复发布、在 advisory 里署名（如果你愿意）。

## 这个项目的威胁模型（写清楚，免得误会）

- mirage 是**混淆**，不是加密：它让图片"看不出内容"，不保证"抗专业分析"。
- 密码模式用 PBKDF2-SHA256 + 随机盐派生种子；`sizeCheck` 是**校验和**，不是签名——
  能改图的人也能改它，这一点已知且接受。
- 网页版全程本地处理，不上传任何图片；仓库里没有遥测、没有远程调用。
- 依赖只有 `pngjs` 与 `jpeg-js`；CI 与 Dependabot 会盯着它们。
