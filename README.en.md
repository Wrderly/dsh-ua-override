# dsh-ua-override

> Rewrites the outbound `User-Agent` of DSH requests at the `fetch` boundary, and applies a policy to the `x-deepseek-harness-*` attribution headers.

[![test](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml/badge.svg)](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/dsh-ua-override.svg)](https://www.npmjs.com/package/dsh-ua-override)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](./package.json)
[![中文](https://img.shields.io/badge/README-%E4%B8%AD%E6%96%87-2f81f7.svg)](./README.md)

DSH (DeepSeek Harness) sends its own identity on every model request:

```
user-agent: deepseek-harness/<version> (+https://github.com/deepseek-ai/deepseek-harness)
x-deepseek-harness-user-id: ...
x-deepseek-harness-session-id: ...
```

The plugin replaces that UA with a configured value (default `claude-code/2.0.0`) and strips, keeps, or renames the attribution headers. The change happens on requests only: DSH's identity constants and `app.asar` stay as they are.

## How it hooks in

The plugin wraps `globalThis.fetch`:

- provider adapters spread attribution headers first and let auth headers override the same keys, which makes `fetch` the last boundary where `user-agent` can still be changed
- `APP_IDENTITY` is left alone, so the model catalog's per-client version rules and OTel's `service.name` / `service.version` keep their values
- the wrapper is installed once in `apply`, and configuration is read per request

The scope is the whole process, not one session.

## Install

### From npm

```powershell
cd ~/.dsh/profiles/<profile>
pnpm add dsh-ua-override
```

Then add the package name to `dsh.profile.bundles` in that profile's `package.json`:

```json
"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-ua-override"]
```

The `cordis.patch.yml` configuration row is in the next section. Restart DSH after adding a bundle entry.

Installed this way the package sits in the profile's `node_modules` next to `@deepseek-ai/schemastery`, so the bare import in `lib/index.js` resolves upward and no peer junction is needed.

### From source

```powershell
# Windows
pwsh ./scripts/install.ps1
```

The script:

1. copies the checkout to `~/.dsh/plugins/dsh-ua-override` (replacing an existing copy)
2. links it into `~/.dsh/profiles/<profile>/node_modules`
3. adds a `link:` dependency and a `dsh.profile.bundles` entry to the profile's `package.json`
4. appends a `- id: ua-override` config row to the profile's `cordis.patch.yml`
5. creates a peer junction for `@deepseek-ai/schemastery` inside the plugin directory, pointing at the profile's copy

Files changed in steps 3 and 4 are backed up next to themselves as `.bak-*`. The script is re-runnable. Optional parameters: `-Profile <path>`, `-PluginsRoot <path>`.

Step 5 is required for the source install: the plugin directory lives outside the profile's `node_modules`, so the bare `@deepseek-ai/schemastery` import cannot resolve upward to the host's copy.

The package is `dsh-ua-override`; the plugin instance id is `ua-override` (the `id:` in `cordis.patch.yml`, also the settings namespace). The instance id lives in your profile, so a package rename keeps your saved configuration.

## Configuration

Set it in the profile's `cordis.patch.yml`:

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

| field | default | meaning |
| --- | --- | --- |
| `enabled` | `true` | master switch; off sends every request untouched |
| `userAgent` | `claude-code/2.0.0` | the UA to send |
| `rewriteUserAgent` | `true` | off handles attribution headers only |
| `matchUserAgent` | `deepseek[\s_-]*harness` | rewrite only requests whose UA matches; empty matches any UA |
| `rewriteAll` | `false` | ignore the matcher and rewrite every http(s) request |
| `headerPolicy` | `strip` | `strip` removes attribution headers, `keep` keeps them, `rename` renames by map |
| `renameTo` | `{}` | rename map for `rename` mode, e.g. `{ "x-deepseek-harness-user-id": "x-client-user-id" }` |
| `stripUnmapped` | `true` | in `rename` mode, remove headers without a mapping |
| `extraHeaders` | `{}` | headers added to every rewritten request |
| `dumpPath` | `''` | when set, one JSON line per rewrite |
| `verbose` | `false` | log each rewrite |

The settings page is **Settings → Plugins → dsh-ua-override** (instance id `ua-override`). All eleven fields are editable there; changes apply immediately and are written back to the profile's `cordis.patch.yml`.

## Commands

```
/ua status    # current configuration, hit count, last rewrite
/ua scan      # full JSON of the last rewritten request
/ua on        # enable for this process
/ua off       # disable for this process
```

`/ua on` and `/ua off` toggle the state of this process and leave the patch file alone.

## Behaviour

- idempotent install: state lives on `Symbol.for('ua-override.state')`, and a module reload replaces the wrapper instead of stacking one
- uninstall restores only its own wrapper (`globalThis.fetch === patched`)
- non-http(s) requests, requests that do not match, and requests while `enabled: false` pass straight through
- a failing wrapper logs once and falls back to the original request
- configuration is read per request

## Fair use

Spoofing a User-Agent may violate some upstream services' terms. Use it only where you are allowed to (local debugging, self-hosted gateways) and at your own risk.

## Development

```bash
npm install
npm test          # 29 node:test cases
npm run smoke     # end-to-end against a local HTTP server
```

Layout:

```
lib/policy.js        pure functions: config normalisation, UA matching, header policy
lib/index.js         host half: fetch wrapper, state, /ua command, Config schema
lib/client.js        client half: settings page card (window.__ModuleLoader__ bundle)
test/                unit tests (policy / fetch wrapper / card rendering)
scripts/smoke.mjs    end-to-end check
scripts/install.ps1  link installer
```

## License

MIT © 2026 Wrderly
