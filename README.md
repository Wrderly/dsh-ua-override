# dsh-ua-override

> 在 fetch 边界改写 DSH 所有出站 HTTP(S) 请求的 `User-Agent`，并按策略处理 `x-deepseek-harness-*` 归属头。

[![test](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml/badge.svg)](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](./package.json)
[![English](https://img.shields.io/badge/README-English-2f81f7.svg)](./README.en.md)

DSH（DeepSeek Harness）默认在每次模型请求上带自己的身份头：

```
user-agent: deepseek-harness/<version> (+https://github.com/deepseek-ai/deepseek-harness)
x-deepseek-harness-user-id: ...
x-deepseek-harness-session-id: ...
```

这个插件把出站请求的 UA 换成你指定的值（默认 `claude-code/2.0.0`），并删除 / 保留 / 改名那些归属头。**它只改请求，不改 DSH 的身份常量**，也不碰 `app.asar`。

## 它改在哪一层

插件包装 `globalThis.fetch`，而不是替换 provider 适配器、也不是修改 `APP_IDENTITY`：

- 适配器构造头时会把 attribution 头铺在最前面，之后 auth 头会覆盖同名键；`fetch` 是最后一道能改到 `user-agent` 的边界
- 不碰 `APP_IDENTITY` ⇒ model catalog 的按客户端版本规则、OTel 的 `service.name` 保持原样
- 包装层可热插拔：关掉后下一个请求立刻恢复原样，进行中的流不受影响

作用域是**整个进程**，不是单个会话。

## 安装

```bash
# 从 GitHub 安装（DSH 会读取 package.json 里的 dsh.install 提示）
dsh plugin add github:Wrderly/dsh-ua-override

# 或从 npm 安装（发布后可用）
dsh plugin install dsh-ua-override
```

也可以让「设置 → 插件」里的插件市场按 `dsh-plugin` 主题搜索到它。

### 手动 link 安装（开发与本地调试）

```powershell
# Windows
pwsh ./scripts/install.ps1
```

脚本会：把仓库复制到 `~/.dsh/plugins/dsh-ua-override`，在 `~/.dsh/profiles/<profile>/node_modules` 建 junction，往 profile 的 `package.json` 加 `link:` 依赖与 bundle 条目，并在 `cordis.patch.yml` 追加 `ua-override` 段（先备份）。

> **注意**：以 `link:` 方式安装的插件，DSH 不会重映射裸包名 `@deepseek-ai/*`。如果加载时报
> `ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`，
> 需要给插件目录建一个 peer junction，指向 profile 里那份（`scripts/install.ps1` 会自动做）。

包名是 `dsh-ua-override`，插件在 DSH 里的实例 id 是 `ua-override`（`cordis.patch.yml` 的 `id:`，也是设置命名空间），两者刻意不同：后者是写在你 profile 里的稳定标识，改包名不会丢配置。

## 配置

配置写在 profile 的 `cordis.patch.yml`（设置页改的也是它，`applies: live`）：

```yaml
- id: ua-override
  config:
    enabled: true
    userAgent: 'claude-code/2.0.0'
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
| `enabled` | `true` | 总开关；关闭后所有请求原样发出 |
| `userAgent` | `claude-code/2.0.0` | 改写后的 UA |
| `rewriteUserAgent` | `true` | 关掉后只处理归属头，不动 UA |
| `matchUserAgent` | `deepseek[\s_-]*harness` | 只改写 UA 匹配该正则的请求；空串 = 匹配任意 |
| `rewriteAll` | `false` | 为真时忽略上面的匹配，所有 http(s) 请求都改 |
| `headerPolicy` | `strip` | `strip` 删除归属头 / `keep` 保留 / `rename` 按映射改名 |
| `renameTo` | `{}` | `rename` 模式下的映射，如 `{ "x-deepseek-harness-user-id": "x-client-user-id" }` |
| `stripUnmapped` | `true` | `rename` 模式下，没有映射的归属头是否删除 |
| `extraHeaders` | `{}` | 每个被改写请求都附加的头 |
| `dumpPath` | `''` | 非空时，每次改写追加一行 JSON（排障用） |
| `verbose` | `false` | 打印每次改写 |

设置页：**设置 → 插件 → dsh-ua-override**（实例 id `ua-override`）。11 个字段都由插件自带的 client 半渲染；DSH 本身没有「从 Config schema 自动生成设置页」的机制，卡片必须由插件注册到 `plugins.bundle.config` / `plugins.row.config` 插槽。

## 命令

在 DSH 里输入：

```
/ua status    # 当前配置、命中次数、最近一次改写
/ua scan      # 列出最近的请求及其 UA
/ua on        # 临时开启（不改 patch 文件）
/ua off       # 临时关闭
```

## 行为细节

- 安装是幂等的：状态存在 `Symbol.for('ua-override.state')` 上，模块被 HMR 重载时替换包装层而不是叠加
- 卸载只还原**自己**的包装：`globalThis.fetch === patched` 才恢复，不会摘掉别人的 wrapper
- 非 `http(s)` 请求、未命中的请求、`enabled: false` 的请求都直接透传
- 包装层出错时记一次警告并退回原始请求（失败开放），不会把 DSH 的模型请求弄挂
- 每个请求实时读取配置，改配置无需重启

## 合规提醒

伪装 User-Agent 可能违反某些上游服务的条款。请只在你有权这样做的环境里使用（例如本地调试、自建网关），并自行承担后果。

## 排障

**加载时报 `ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`**
以 `link:` 安装时 DSH 不会替你重映射裸包名。在插件目录里 `npm install`，或建 peer junction 指向 profile 里那份（`scripts/install.ps1` 已处理）。

**设置页看不到卡片**
这个 DSH 版本没有「从 Config schema 自动生成设置页」的机制，卡片由插件的 client 半提供。确认 `package.json` 里有 `exports["./client"]` 与 `dsh.client`，且已重开 DSH（client bundle 在启动时 compose）。

**Windows 上 `git push` 报 `schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS`**
换掉 git 的 TLS 后端：

```powershell
git config --local http.sslBackend openssl
```

## 开发

```bash
npm install          # 需要能解析 @deepseek-ai/schemastery
npm test             # node --test：29 条测试
npm run smoke        # 端到端：起本地 HTTP 服务验证真实收到的头
```

> 在受限沙箱里 `node --test` 可能因 `spawn EPERM`（测试运行器要给每个文件起子进程）失败，改用 `node --test --test-isolation=none`。

目录：

```
lib/policy.js        纯函数：配置归一化、UA 匹配、头策略（无副作用，好测）
lib/index.js         宿主半：fetch 包装、state、/ua 命令、Config schema
lib/client.js        客户端半：设置页卡片（window.__ModuleLoader__ bundle）
test/                单元测试（policy / fetch 包装 / 卡片渲染）
scripts/smoke.mjs    端到端：起本地 http 服务，让它真实发请求并记录服务端看到的头
scripts/install.ps1  手动 link 安装器
```

## License

MIT © 2026 Wrderly
