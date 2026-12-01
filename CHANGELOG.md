# Changelog

## 0.1.1 — 未发布

- `@deepseek-ai/schemastery` 从 `dependencies` 移到 `peerDependencies`（`>=3.18.2 <4`），本地测试放 `devDependencies`：宿主安装只保留一份 schemastery，`volatile` 句柄的类型与身份判定因此一致
- README 按可验证的事实重写，安装、配置、命令、行为各节与实际实现对齐
- README（中英）增加 npm 安装路径：`pnpm add dsh-ua-override` + profile 的 `dsh.profile.bundles` 条目，并说明源码安装为何需要 peer junction
- 新增 `.github/workflows/publish.yml`：tag 推送时用 OIDC trusted publishing 发布，不依赖长期 token
- 「归属头策略」不再用原生 `<select>`，改为三个页内按钮（`aria-pressed` 标记当前值）：原生下拉的弹层由系统绘制，深色主题下选项文字与弹层底色都不可控
- 策略的提示文案写明三个取值对应的行为，按钮只保留短标签
- 30 条测试（新增设置页策略按钮渲染）

## 0.1.0 — 2026-11-29

首个版本。仓库与包名遵循 DSH 插件惯例 `dsh-<名字>`：包是 `dsh-ua-override`，实例 id（`cordis.patch.yml` 的 `id:`、设置命名空间）保持 `ua-override`。

- 在 `globalThis.fetch` 边界改写出站请求的 `User-Agent`
- 归属头策略：`strip` / `keep` / `rename`（`renameTo` 映射，`stripUnmapped` 控制未映射项）
- 只改写 UA 命中 `matchUserAgent` 的请求，`rewriteAll` 可关闭匹配
- `extraHeaders` 附加固定头；`dumpPath` 追加每次改写的 JSON 记录
- 每个请求实时读配置，改配置即时生效；`enabled: false` 时不安装副作用
- 幂等安装（`Symbol.for` 状态）、只还原自己的包装层、出错失败开放
- `/ua status|scan|on|off` 命令
- 自带 client 半：设置页卡片（设置 → 插件 → ua-override），字段全部 `volatile`
- 29 条测试（纯函数策略 / 真实 fetch 包装 / 设置页卡片渲染）+ 端到端 smoke
