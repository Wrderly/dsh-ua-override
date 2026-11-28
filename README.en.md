# dsh-ua-override

> A DSH plugin that rewrites the outbound `User-Agent` of every harness request (and handles the `x-deepseek-harness-*` attribution headers) at the `fetch` boundary.

[![test](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml/badge.svg)](https://github.com/Wrderly/dsh-ua-override/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](./package.json)
[![中文](https://img.shields.io/badge/README-%E4%B8%AD%E6%96%87-2f81f7.svg)](./README.md)

DSH sends its own identity on every model request:

```
user-agent: deepseek-harness/<version> (+https://github.com/deepseek-ai/deepseek-harness)
x-deepseek-harness-user-id: ...
x-deepseek-harness-session-id: ...
```

This plugin replaces that UA with one you choose (default `claude-code/2.0.0`) and strips, keeps, or renames the attribution headers. It changes requests only — it never touches DSH's identity constants or `app.asar`.

## How it hooks in

The plugin wraps `globalThis.fetch` instead of replacing provider adapters or mutating `APP_IDENTITY`:

- adapters spread attribution headers first and let auth headers override them, so `fetch` is the last boundary where `user-agent` can still be changed
- leaving `APP_IDENTITY` alone keeps the model catalog's per-client version rules and OTel's `service.name` intact
- the wrapper is hot-swappable and process-wide: turn it off and the next request goes out untouched

## Install

One verified path only: link the checkout into a local DSH profile. npm publishing and a plugin-market listing are not done yet; this section will grow once they are.

```powershell
# Windows
pwsh ./scripts/install.ps1
```

The script copies the repo to `~/.dsh/plugins/dsh-ua-override`, links it into the profile's `node_modules`, registers the bundle, and appends a config row to `cordis.patch.yml`.

The package is `dsh-ua-override`; the plugin instance id is `ua-override` (the `id:` in `cordis.patch.yml`, also the settings namespace). They differ on purpose so a rename never loses your profile config.

## Configuration

Either edit the plugin's settings page (**Settings → Plugins → dsh-ua-override**, `applies: live`) or set it in the profile's `cordis.patch.yml`:

| field | default | meaning |
| --- | --- | --- |
| `enabled` | `true` | master switch; off = every request untouched |
| `userAgent` | `claude-code/2.0.0` | the UA to send |
| `rewriteUserAgent` | `true` | off = only touch attribution headers |
| `matchUserAgent` | `deepseek[\s_-]*harness` | rewrite only requests whose UA matches; empty = any |
| `rewriteAll` | `false` | ignore the matcher, rewrite every http(s) request |
| `headerPolicy` | `strip` | `strip` / `keep` / `rename` |
| `renameTo` | `{}` | rename map, e.g. `{ "x-deepseek-harness-user-id": "x-client-user-id" }` |
| `stripUnmapped` | `true` | in `rename` mode, drop headers with no mapping |
| `extraHeaders` | `{}` | headers added to every rewritten request |
| `dumpPath` | `''` | append one JSON line per rewrite |
| `verbose` | `false` | log each rewrite |

## Commands

```
/ua status   /ua scan   /ua on   /ua off
```

`/ua scan` prints the full record of the last rewritten request; `/ua on` and `/ua off` toggle the wrapper for this process without touching the patch file.

## Behaviour

- idempotent install (`Symbol.for('ua-override.state')`); a reload replaces the wrapper instead of stacking one
- uninstall only restores its own wrapper (`globalThis.fetch === patched`)
- non-http(s), non-matching, and `enabled: false` requests pass straight through
- a failing wrapper logs once and falls back to the original request (fail-open)
- configuration is read per request, so changes apply without a restart

## Development

```bash
npm install
npm test        # 29 node:test cases
npm run smoke   # end-to-end against a local HTTP server
```

## Fair use

Spoofing a User-Agent may violate some upstream services' terms. Use it only where you are allowed to (local debugging, self-hosted gateways) and at your own risk.

## License

MIT © 2026 Wrderly
