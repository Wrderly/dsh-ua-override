/**
 * ua-override — host half.
 *
 * Rewrites the outbound `User-Agent` of every harness request, and applies a
 * policy to the `x-deepseek-harness-*` attribution headers, at the
 * `globalThis.fetch` boundary.
 *
 * Why that boundary: the adapter already resolved auth headers and built the
 * final `Headers` bag before `fetch` is called, and its `options` object is
 * frozen, so a `llm/stream` waterfall cannot be used to replace it. Everything
 * below therefore works on the serialized request only; providers, models,
 * routes, credentials and tool names are untouched. In particular the plugin
 * never mutates `APP_IDENTITY`, so the model catalog and OTel telemetry (which
 * both read `x-deepseek-harness-user-id` / `service.name` from it) are
 * unaffected.
 *
 * Hot switching: one process-wide holder keyed by `Symbol.for`, soft-disabled
 * through `state.enabled`. A fiber dispose flips the switch instead of ripping
 * the wrapper out, because removing a layer from a shared `globalThis.fetch`
 * chain races with every other plugin that wrapped it.
 */

import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

import z from '@deepseek-ai/schemastery'

import { DEFAULT_MATCH, DEFAULT_USER_AGENT, HEADER_POLICIES, applyHeaderPolicy, normalizeConfig } from './policy.js'

export const name = 'ua-override'

/**
 * Settings-card schema.
 *
 * Every field is `.volatile()`, which is precisely what makes it show up on the
 * generated settings page: the host's `volatileForm()` keeps only fields whose
 * nearest ancestor is volatile and drops an entry that has none. A volatile
 * field reaches `apply()` as a live handle, so `normalizeConfig()` unwraps it
 * (`.get()`) and the fetch wrapper re-reads the values on every request.
 *
 * No `.min()`/`.max()`/enum narrowing on purpose: schema parsing rejects an
 * out-of-range value by refusing to load the plugin, while `normalizeConfig()`
 * reports and falls back, which is the behaviour we want for a proxy hook.
 */
export const Config = z.object({
  enabled: z
    .boolean()
    .default(true)
    .description('总开关。关掉后所有请求原样透传（fetch 包装器仍保留，可随时再打开）。')
    .volatile(),
  userAgent: z
    .string()
    .default(DEFAULT_USER_AGENT)
    .description('替换后的 User-Agent 字符串。默认 claude-code/2.0.0。')
    .volatile(),
  rewriteUserAgent: z
    .boolean()
    .default(true)
    .description('关掉后不改 User-Agent，只按下面的策略处理 x-deepseek-harness-* 归属头。')
    .volatile(),
  matchUserAgent: z
    .string()
    .default(DEFAULT_MATCH)
    .description(
      '只有请求当前的 User-Agent 匹配这个正则时才改写（默认匹配 deepseek-harness）。留空 = 匹配所有请求。',
    )
    .volatile(),
  rewriteAll: z
    .boolean()
    .default(false)
    .description('忽略 matchUserAgent，所有 http(s) 请求的 User-Agent 都改写。')
    .volatile(),
  headerPolicy: z
    .string()
    .default('strip')
    .description(`x-deepseek-harness-* 归属头的处理方式：${HEADER_POLICIES.join(' | ')}。strip=删掉，keep=原样保留，rename=按映射表改名。`)
    .volatile(),
  renameTo: z
    .dict(z.string())
    .description('rename 模式的映射表：键=原头名（小写，如 x-deepseek-harness-user-id），值=新头名。未列出的头见 stripUnmapped。')
    .volatile(),
  stripUnmapped: z
    .boolean()
    .default(true)
    .description('rename 模式下，映射表里没有的归属头直接删掉；关掉则原样保留。')
    .volatile(),
  extraHeaders: z
    .dict(z.string())
    .description('额外写死的请求头：键=头名，值=头值。只在命中的请求上添加。')
    .volatile(),
  dumpPath: z
    .string()
    .description('非空时，每次改写追加一行 JSON 到这个文件（仅调试用，默认不写）。')
    .volatile(),
  verbose: z
    .boolean()
    .default(false)
    .description('在宿主日志里打印每次改写的细节。')
    .volatile(),
})

const STATE_KEY = Symbol.for('ua-override.state')
const FETCH_KEY = Symbol.for('ua-override.fetch')
const COMMAND_NAME = 'ua'

/** Fresh process-wide state. Counters survive a hot reload via {@link stateOf}. */
export function createState() {
  return {
    enabled: true,
    /**
     * Raw entry config as `apply()` received it. It is re-normalized per
     * request because volatile settings arrive as live handles: editing the
     * settings card may update the handle without remounting this fiber.
     */
    raw: null,
    config: normalizeConfig({}),
    /** Live fibers that own this state; the wrapper runs while > 0. */
    instances: 0,
    /** Monotonic token of the newest fiber; older disposals must not disable it. */
    seq: 0,
    owner: 0,
    rewrites: 0,
    headerChanges: 0,
    installedAt: null,
    last: null,
    lastError: null,
    warned: false,
  }
}

function stateOf() {
  const fresh = createState()
  const existing = globalThis[STATE_KEY]
  if (existing !== undefined && typeof existing === 'object') {
    // A reload may reuse state created by an older build; fill in new counters
    // instead of producing NaN.
    for (const [key, value] of Object.entries(fresh)) {
      if (!(key in existing)) existing[key] = value
    }
    return existing
  }
  globalThis[STATE_KEY] = fresh
  return fresh
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Config as it is right now: the raw entry config re-read, so a value edited in
 * the settings card applies on the next request even when the fiber stays up.
 * @param {ReturnType<typeof createState>} state
 */
function currentConfig(state) {
  if (state.raw === null || state.raw === undefined) return state.config
  try {
    return normalizeConfig(state.raw)
  } catch {
    return state.config
  }
}

function makeLogger(ctx, verbose) {
  const write = (level, text) => {
    try {
      const logger = ctx?.logger
      const sink = logger !== undefined && logger !== null ? logger[level] : undefined
      if (typeof sink === 'function') {
        sink.call(logger, `[ua-override] ${text}`)
        return
      }
    } catch {
      // Logger unusable — fall through to console rather than losing the message.
    }
    // eslint-disable-next-line no-console
    console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log'](`[ua-override] ${text}`)
  }
  return {
    info: (text) => write('info', text),
    warn: (text) => write('warn', text),
    error: (text) => write('error', text),
    debug: (text) => {
      if (verbose) write('info', text)
    },
  }
}

function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return url.length > 80 ? `${url.slice(0, 80)}…` : url
  }
}

function appendDump(config, record) {
  if (typeof config.dumpPath !== 'string' || config.dumpPath === '') return
  try {
    appendFileSync(config.dumpPath, `${JSON.stringify(record)}\n`)
  } catch {
    // Best effort: a broken dump path must never fail a model request.
  }
}

/**
 * Install (or re-install) the process-wide fetch wrapper.
 *
 * Re-installing is safe and idempotent: the previous holder — which uses the
 * same `Symbol.for` key — is detached first, and detaching only restores
 * `fetch` when our wrapper is still the outermost function. A hot reload
 * therefore replaces the code but never stacks a second layer.
 *
 * @param {ReturnType<typeof createState>} state
 * @param {ReturnType<typeof makeLogger>} log
 */
export function installFetch(state, log) {
  const previous = globalThis[FETCH_KEY]
  if (previous !== undefined && typeof previous.detach === 'function') previous.detach()

  const original = globalThis.fetch
  if (typeof original !== 'function') {
    log.warn('global fetch is unavailable; the User-Agent override is inactive')
    return undefined
  }

  const holder = { installed: true, original, state, patched: undefined, detach: undefined }

  const patched = async function uaOverrideFetch(input, init) {
    const live = currentConfig(state)
    try {
      if (state.enabled === false || live === undefined || live === null || live.enabled === false) {
        return holder.original(input, init)
      }
      const url = input instanceof Request ? input.url : String(input)
      if (!/^https?:/i.test(url)) return holder.original(input, init)

      const source = init?.headers ?? (input instanceof Request ? input.headers : undefined)
      const headers = new Headers(source)
      const outcome = applyHeaderPolicy(headers, live)
      if (!outcome.changed) return holder.original(input, init)

      state.rewrites += 1
      state.headerChanges += outcome.stripped.length + outcome.renamed.length
      state.last = {
        at: new Date().toISOString(),
        host: hostOf(url),
        userAgentBefore: outcome.uaBefore,
        userAgent: outcome.uaAfter,
        stripped: outcome.stripped,
        renamed: outcome.renamed,
        extra: outcome.extra,
      }
      if (live.verbose) {
        log.info(
          `rewrote ${state.last.host} (ua=${outcome.uaAfter ?? 'unchanged'}, ` +
            `stripped=${outcome.stripped.length}, extra=${outcome.extra.length})`,
        )
      }
      appendDump(live, state.last)

      const nextInit = { ...(init ?? {}), headers }
      if (input instanceof Request) return holder.original(new Request(input, nextInit))
      return holder.original(input, nextInit)
    } catch (error) {
      state.lastError = { at: new Date().toISOString(), message: message(error) }
      if (!state.warned) {
        state.warned = true
        log.warn(`request left unchanged after a header rewrite error: ${state.lastError.message}`)
      }
      return holder.original(input, init)
    }
  }

  holder.patched = patched
  holder.detach = () => {
    if (globalThis.fetch === patched) globalThis.fetch = original
    if (globalThis[FETCH_KEY] === holder) delete globalThis[FETCH_KEY]
  }
  globalThis.fetch = patched
  globalThis[FETCH_KEY] = holder
  return holder
}

function summarize(state) {
  const config = currentConfig(state)
  const scope = config.rewriteAll ? 'every http(s) request' : `UA matching ${config.matchUserAgent || '<any>'}`
  const last = state.last
  return [
    `ua-override — ${state.enabled ? 'ACTIVE' : 'OFF'} (${state.instances} live fiber(s))`,
    `user-agent      : ${config.rewriteUserAgent ? config.userAgent : 'off'}`,
    `scope           : ${scope}`,
    `attribution hdrs: ${config.headerPolicy}${config.headerPolicy === 'rename' ? ` (${Object.keys(config.renameTo).length} mapped)` : ''}`,
    `extra headers   : ${Object.keys(config.extraHeaders).join(', ') || 'none'}`,
    '',
    `requests treated: ${state.rewrites}`,
    `headers touched : ${state.headerChanges}`,
    last === null
      ? 'last rewrite    : (no request yet)'
      : `last rewrite    : ${last.host} @ ${last.at}`,
    last === null ? '' : `  user-agent    : ${last.userAgentBefore ?? '(absent)'} -> ${last.userAgent ?? '(absent)'}`,
    last === null || last.stripped.length === 0 ? '' : `  stripped      : ${last.stripped.join(', ')}`,
    last === null || last.renamed.length === 0 ? '' : `  renamed       : ${last.renamed.join(', ')}`,
    last === null || last.extra.length === 0 ? '' : `  set           : ${last.extra.join(', ')}`,
    state.lastError === null ? '' : `last error      : ${state.lastError.message} @ ${state.lastError.at}`,
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function handleCommand(invocation, state, log) {
  const raw = String(invocation?.rawInput ?? '').trim().toLowerCase()
  const action = raw.split(/\s+/).filter(Boolean)[0] ?? 'status'
  if (action === 'on' || action === 'enable') {
    state.enabled = true
    log.info('enabled for this process')
    return { kind: 'success', text: summarize(state) }
  }
  if (action === 'off' || action === 'disable') {
    state.enabled = false
    log.info('disabled for this process')
    return { kind: 'success', text: summarize(state) }
  }
  if (action === 'scan') {
    if (state.last === null) {
      return { kind: 'error', text: 'No request has been rewritten yet.' }
    }
    return { kind: 'success', text: JSON.stringify(state.last, null, 2) }
  }
  if (action !== 'status' && action !== '') {
    return { kind: 'error', text: `Unknown action "${action}". Use status, scan, on, or off.` }
  }
  return { kind: 'success', text: summarize(state) }
}

function installCommand(ctx, state, log) {
  try {
    ctx.inject(['commands'], (scoped) => {
      scoped.effect(
        () =>
          scoped.commands.register({
            name: COMMAND_NAME,
            description: 'Report, scan, or toggle the outbound User-Agent override',
            input: { hint: '[status|scan|on|off]' },
            recordInput: false,
            handler: (invocation) => handleCommand(invocation, state, log),
          }),
        'ua-override:command',
      )
    })
  } catch (error) {
    log.warn(`command not registered: ${message(error)}`)
  }
}

/**
 * Cordis entry point.
 * @param {object} ctx
 * @param {unknown} config entry config from `cordis.patch.yml`
 */
export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  const state = stateOf()
  const log = makeLogger(ctx, settings.verbose)

  if (settings.matcherError !== null) {
    log.warn(`invalid matchUserAgent (${settings.matcherError}); using the default pattern instead`)
  }

  state.raw = config
  state.config = settings
  state.enabled = settings.enabled
  state.installedAt = new Date().toISOString()
  const token = (state.seq += 1)
  state.owner = token
  state.instances += 1

  try {
    installFetch(state, log)
  } catch (error) {
    log.error(`fetch hook not installed: ${message(error)}`)
  }

  try {
    ctx.effect(
      () => () => {
        state.instances = Math.max(0, state.instances - 1)
        // Only the newest fiber may switch the layer off; an older fiber that
        // disposes late must not silence the fresh one.
        if (state.owner !== token) return
        state.owner = 0
        state.enabled = false
      },
      'ua-override:lifecycle',
    )
  } catch {
    // A fiber without effect support still gets the wrapper; it just cannot be
    // switched off without a restart.
  }

  installCommand(ctx, state, log)

  log.info(
    `active — UA -> ${settings.rewriteUserAgent ? settings.userAgent : 'off'}, ` +
      `scope ${settings.rewriteAll ? 'all http(s) requests' : `UA ~ /${settings.matchUserAgent || '.*'}/`}, ` +
      `attribution headers ${settings.headerPolicy}`,
  )
}

export default { name, apply, Config }
