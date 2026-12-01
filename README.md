# dsh-ua-override

> 在 `fetch` 边界改写 DSH 出站 HTTP(S) 请求的 `User-Agent`，并按策略处理 `x-deepseek-harness-*` 归属头。

[![test](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml/badge.svg)](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/dsh-ua-override.svg)](https://www.npmjs.com/package/dsh-ua-override)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](./package.json)
[![English](https://img.shields.io/badge/README-English-2f81f7.svg)](./README.en.md)

DSH（DeepSeek Harness）在每次模型请求上带自己的身份头：

```
user-agent: deepseek-harness/<version> (+https://github.com/deepseek-ai/deepseek-harness)
x-deepseek-harness-user-id: ...
x-deepseek-harness-session-id: ...
```

插件把 UA 换成配置的值（默认 `claude-code/2.0.0`），并对归属头执行删除 / 保留 / 改名。改动只发生在请求上：DSH 的身份常量与 `app.asar` 保持原样。

## 它改在哪一层

插件包装 `globalThis.fetch`：

- provider 适配器构造头时把 attribution 头铺在最前，auth 头随后覆盖同名键，`fetch` 是最后一个能改到 `user-agent` 的边界
- `APP_IDENTITY` 不动，model catalog 的按客户端版本规则与 OTel 的 `service.name` / `service.version` 保持原值
- 包装在 `apply` 时安装一次，配置按请求读取

作用域是整个进程，不是单个会话。

## 安装

### 从 npm

```powershell
cd ~/.dsh/profiles/<profile>
pnpm add dsh-ua-override
```

再把包名加进该 profile `package.json` 的 `dsh.profile.bundles`：

```json
"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-ua-override"]
```

`cordis.patch.yml` 的配置段见下一节。新增 bundle 条目后重启 DSH。

这种方式下包装在 profile 的 `node_modules` 里，与 `@deepseek-ai/schemastery` 同层，`lib/index.js` 的裸包名可以向上解析，不需要额外的 peer junction。

### 从源码

```powershell
# Windows
pwsh ./scripts/install.ps1
```

脚本做的事：

1. 把仓库复制到 `~/.dsh/plugins/dsh-ua-override`（已存在则替换）
2. 在 `~/.dsh/profiles/<profile>/node_modules` 建指向它的 junction
3. 往 profile 的 `package.json` 加 `link:` 依赖与 `dsh.profile.bundles` 条目
4. 往 profile 的 `cordis.patch.yml` 追加 `- id: ua-override` 配置段
5. 在插件目录建 `@deepseek-ai/schemastery` 的 peer junction，指向 profile 里那份

第 3、4 步改动的文件先备份到同目录的 `.bak-*`。脚本可重复执行。可选参数 `-Profile <路径>`、`-PluginsRoot <路径>`。

第 5 步是源码安装必需的：插件目录在 profile 的 `node_modules` 之外，裸包名 `@deepseek-ai/schemastery` 无法向上解析到宿主那一份。

包名是 `dsh-ua-override`，DSH 里的实例 id 是 `ua-override`（`cordis.patch.yml` 的 `id:`，也是设置命名空间）。两者不同：实例 id 写在你的 profile 里，改包名不影响已保存的配置。

## 配置

写在 profile 的 `cordis.patch.yml`：

```yaml
- id: ua-override
  config:
    enabled: true
    userAgent: 'claude-code/2.0.0'
    rewriteUserAgent: true
    matchUserAgent: 'deepseek[\s_-]*harness'
    rewriteAll: false
    headerPolicy: strip
    renameTo: {}
    stripUnmapped: true
    extraHeaders: {}
    dumpPath: ''
    verbose: false
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后请求原样发出 |
| `userAgent` | `claude-code/2.0.0` | 改写后的 UA |
| `rewriteUserAgent` | `true` | 关闭后只处理归属头 |
| `matchUserAgent` | `deepseek[\s_-]*harness` | 只改写 UA 匹配该正则的请求；空串匹配任意 UA |
| `rewriteAll` | `false` | 为真时忽略匹配，所有 http(s) 请求都改写 |
| `headerPolicy` | `strip` | `strip` 删除归属头 / `keep` 保留 / `rename` 按映射改名 |
| `renameTo` | `{}` | `rename` 模式的映射，如 `{ "x-deepseek-harness-user-id": "x-client-user-id" }` |
| `stripUnmapped` | `true` | `rename` 模式下删除没有映射的归属头 |
| `extraHeaders` | `{}` | 附加到每个被改写请求的头 |
| `dumpPath` | `''` | 非空时每次改写追加一行 JSON |
| `verbose` | `false` | 打印每次改写 |

设置页在 **设置 → 插件 → dsh-ua-override**（实例 id `ua-override`），11 个字段全部可编辑，改动即时生效并写回 profile 的 `cordis.patch.yml`。

## 命令

```
/ua status    # 当前配置、命中次数、最近一次改写
/ua scan      # 最近一次被改写请求的完整 JSON
/ua on        # 临时开启
/ua off       # 临时关闭
```

`/ua on` 与 `/ua off` 只切换本进程的状态，不改 patch 文件。

## 行为

- 安装幂等：状态放在 `Symbol.for('ua-override.state')` 上，模块重载时替换包装层，不叠加
- 卸载只还原自己的包装：`globalThis.fetch === patched` 时才恢复
- 非 `http(s)` 请求、未命中的请求、`enabled: false` 时的请求直接透传
- 包装层出错时记一次警告并退回原始请求
- 每个请求实时读取配置

## 合规提醒

伪装 User-Agent 可能违反某些上游服务的条款。只在你有权这样做的环境里使用（例如本地调试、自建网关），并自行承担后果。

## 开发

```bash
npm install
npm test          # node --test：29 条测试
npm run smoke     # 端到端：起本地 HTTP 服务，核对服务端真实收到的头
```

目录：

```
lib/policy.js        纯函数：配置归一化、UA 匹配、头策略
lib/index.js         宿主半：fetch 包装、state、/ua 命令、Config schema
lib/client.js        客户端半：设置页卡片（window.__ModuleLoader__ bundle）
test/                单元测试（policy / fetch 包装 / 卡片渲染）
scripts/smoke.mjs    端到端验证
scripts/install.ps1  link 安装器
```

## License

MIT © 2026 Wrderly
