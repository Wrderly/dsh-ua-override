# Security policy

## What this plugin can do

`dsh-ua-override` wraps the process-wide `globalThis.fetch` and rewrites request
headers before they leave DSH. Concretely it can:

- change the `user-agent` header of any `http(s)` request the harness makes
- strip, keep, or rename `x-deepseek-harness-*` attribution headers
- add extra headers from `extraHeaders`
- append one JSON line per rewrite to `dumpPath`, if you set it

It does **not** read, store, or transmit request or response bodies, credentials,
or API keys. The only data it writes is the rewrite log you explicitly enable
(`dumpPath`), which contains the target host, the before/after UA, and the names
of the headers it touched — never header values.

## Boundaries worth knowing

- The plugin runs in the DSH host process with the same privileges as any other
  plugin. Install it from a source you trust.
- `extraHeaders` and `renameTo` send whatever you configure, verbatim. Do not put
  secrets in them through a shared profile patch.
- Rewriting the UA can ban an account on a service that forbids it. That risk is
  yours; see "Fair use" in the README.

## Reporting

Open a private security advisory on GitHub
(<https://github.com/Wrderly/dsh-ua-override/security/advisories/new>) rather than
a public issue for anything that could be exploited — for example a way to make
the wrapper leak header values, or a path that lets a request bypass the
fail-open guard.
