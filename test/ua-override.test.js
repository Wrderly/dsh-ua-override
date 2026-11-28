import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_USER_AGENT,
  applyHeaderPolicy,
  normalizeConfig,
  shouldRewriteUserAgent,
} from '../lib/policy.js'
import plugin, { Config, apply, createState, installFetch } from '../lib/index.js'

const FETCH_KEY = Symbol.for('ua-override.fetch')
const STATE_KEY = Symbol.for('ua-override.state')
const HARNESS_UA = 'deepseek-harness/0.2.2-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)'

function quietLog() {
  return { info() {}, warn() {}, error() {}, debug() {} }
}

function detachFetch() {
  const holder = globalThis[FETCH_KEY]
  if (holder !== undefined && typeof holder.detach === 'function') holder.detach()
  delete globalThis[STATE_KEY]
}

/** A fake `fetch` that records every (input, init) it receives. */
function captureFetch() {
  const calls = []
  const fake = async (input, init) => {
    calls.push({ input, init, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) })
    return new Response('ok')
  }
  return { calls, fake }
}

test('normalizeConfig applies defaults', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.enabled, true)
  assert.equal(config.userAgent, DEFAULT_USER_AGENT)
  assert.equal(config.rewriteUserAgent, true)
  assert.equal(config.rewriteAll, false)
  assert.equal(config.headerPolicy, 'strip')
  assert.deepEqual(config.extraHeaders, {})
  assert.equal(config.matcherError, null)
  assert.ok(config.matcher.test(HARNESS_UA))
  assert.ok(!config.matcher.test('curl/8.5.0'))
})

test('normalizeConfig unwraps schemastery-style values', () => {
  const wrap = (value) => ({ get: () => value })
  const config = normalizeConfig({
    enabled: wrap(false),
    userAgent: wrap('my-agent/1.0'),
    headerPolicy: wrap('RENAME'),
    renameTo: wrap({ 'X-Deepseek-Harness-User-Id': 'x-client-user' }),
    extraHeaders: wrap({ 'X-App': 'claude-code' }),
  })
  assert.equal(config.enabled, false)
  assert.equal(config.userAgent, 'my-agent/1.0')
  assert.equal(config.headerPolicy, 'rename')
  assert.deepEqual(config.renameTo, { 'x-deepseek-harness-user-id': 'x-client-user' })
  assert.deepEqual(config.extraHeaders, { 'x-app': 'claude-code' })
})

test('an invalid matchUserAgent falls back to the default pattern', () => {
  const config = normalizeConfig({ matchUserAgent: '(' })
  assert.equal(typeof config.matcherError, 'string')
  assert.ok(config.matcher.test(HARNESS_UA))
  assert.ok(!config.matcher.test('curl/8'))
})

test('an empty matchUserAgent matches every request', () => {
  const config = normalizeConfig({ matchUserAgent: '' })
  assert.equal(config.matcher, null)
  assert.equal(shouldRewriteUserAgent('curl/8', config), true)
})

test('applyHeaderPolicy rewrites the UA and strips attribution headers', () => {
  const config = normalizeConfig({ userAgent: 'target/1.0' })
  const headers = new Headers({
    'user-agent': HARNESS_UA,
    'x-deepseek-harness-user-id': 'u1',
    'x-deepseek-harness-session-id': 's1',
    'content-type': 'application/json',
  })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(outcome.changed, true)
  assert.equal(outcome.uaBefore, HARNESS_UA)
  assert.equal(outcome.uaAfter, 'target/1.0')
  assert.equal(headers.get('user-agent'), 'target/1.0')
  assert.equal(headers.get('x-deepseek-harness-user-id'), null)
  assert.equal(headers.get('x-deepseek-harness-session-id'), null)
  assert.equal(headers.get('content-type'), 'application/json')
  // `Headers` iterates in sorted order, so compare as a set.
  assert.deepEqual(outcome.stripped.sort(), [
    'x-deepseek-harness-session-id',
    'x-deepseek-harness-user-id',
  ])
})

test('a non-matching user-agent is left alone', () => {
  const config = normalizeConfig({})
  const headers = new Headers({ 'user-agent': 'curl/8.5.0' })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(outcome.changed, false)
  assert.equal(headers.get('user-agent'), 'curl/8.5.0')
})

test('rewriteAll wins over the match filter', () => {
  const config = normalizeConfig({ rewriteAll: true, userAgent: 'any/1.0' })
  assert.equal(shouldRewriteUserAgent('curl/8', config), true)
  const headers = new Headers({ 'user-agent': 'curl/8' })
  applyHeaderPolicy(headers, config)
  assert.equal(headers.get('user-agent'), 'any/1.0')
})

test('rename policy remaps known headers and strips the rest', () => {
  const config = normalizeConfig({
    headerPolicy: 'rename',
    renameTo: { 'x-deepseek-harness-user-id': 'x-client-user' },
  })
  const headers = new Headers({
    'user-agent': HARNESS_UA,
    'x-deepseek-harness-user-id': 'u1',
    'x-deepseek-harness-session-id': 's1',
  })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(headers.get('x-client-user'), 'u1')
  assert.equal(headers.get('x-deepseek-harness-user-id'), null)
  assert.equal(headers.get('x-deepseek-harness-session-id'), null)
  assert.deepEqual(outcome.renamed, ['x-deepseek-harness-user-id->x-client-user'])
  assert.deepEqual(outcome.stripped, ['x-deepseek-harness-session-id'])
})

test('rename policy keeps unmapped headers when stripUnmapped is false', () => {
  const config = normalizeConfig({ headerPolicy: 'rename', stripUnmapped: false })
  const headers = new Headers({ 'user-agent': HARNESS_UA, 'x-deepseek-harness-user-id': 'u1' })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(headers.get('x-deepseek-harness-user-id'), 'u1')
  assert.deepEqual(outcome.stripped, [])
})

test('keep policy leaves attribution headers intact', () => {
  const config = normalizeConfig({ headerPolicy: 'keep' })
  const headers = new Headers({ 'user-agent': HARNESS_UA, 'x-deepseek-harness-session-id': 's1' })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(headers.get('x-deepseek-harness-session-id'), 's1')
  assert.deepEqual(outcome.stripped, [])
  assert.equal(outcome.changed, true)
})

test('extraHeaders are set once and are idempotent', () => {
  const config = normalizeConfig({ extraHeaders: { 'x-app': 'claude-code' } })
  const headers = new Headers({ 'user-agent': HARNESS_UA })
  const outcome = applyHeaderPolicy(headers, config)
  assert.equal(headers.get('x-app'), 'claude-code')
  assert.deepEqual(outcome.extra, ['x-app'])
  const again = applyHeaderPolicy(headers, config)
  assert.equal(again.changed, false)
  assert.deepEqual(again.extra, [])
})

test('installFetch rewrites real outbound headers', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.config = normalizeConfig({ userAgent: 'target/9.9' })
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    const response = await fetch('https://api.example.com/v1/messages', {
      method: 'POST',
      headers: {
        'user-agent': HARNESS_UA,
        'x-deepseek-harness-session-id': 's1',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(response.status, 200)
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers.get('user-agent'), 'target/9.9')
  assert.equal(calls[0].headers.get('x-deepseek-harness-session-id'), null)
  assert.equal(calls[0].headers.get('content-type'), 'application/json')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.body, '{}')
  assert.equal(state.rewrites, 1)
  assert.equal(state.last.host, 'api.example.com')
  assert.equal(state.last.userAgentBefore, HARNESS_UA)
  assert.equal(state.last.userAgent, 'target/9.9')
})

test('a Request input keeps its method and body', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.config = normalizeConfig({ userAgent: 'target/1.0' })
  let captured
  globalThis.fetch = async (input) => {
    captured = input
    return new Response('ok')
  }
  try {
    installFetch(state, quietLog())
    const request = new Request('https://api.example.com/v1/messages', {
      method: 'POST',
      headers: { 'user-agent': HARNESS_UA, 'x-deepseek-harness-user-id': 'u' },
      body: '{"a":1}',
    })
    await fetch(request)
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.ok(captured instanceof Request)
  assert.equal(captured.method, 'POST')
  assert.equal(captured.headers.get('user-agent'), 'target/1.0')
  assert.equal(captured.headers.get('x-deepseek-harness-user-id'), null)
  assert.equal(await captured.text(), '{"a":1}')
})

test('requests outside http(s) are passed through untouched', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.config = normalizeConfig({ userAgent: 'target/1.0' })
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    await fetch('file:///C:/tmp/x', { headers: { 'user-agent': HARNESS_UA } })
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls[0].headers.get('user-agent'), HARNESS_UA)
  assert.equal(state.rewrites, 0)
})

test('state.enabled = false passes requests through untouched', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.enabled = false
  state.config = normalizeConfig({ userAgent: 'target/1.0' })
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls[0].headers.get('user-agent'), HARNESS_UA)
  assert.equal(state.rewrites, 0)
})

test('installing twice replaces the layer instead of stacking it', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.config = normalizeConfig({ userAgent: 'target/1.0' })
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    const first = globalThis.fetch
    installFetch(state, quietLog())
    assert.notEqual(globalThis.fetch, first)
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls.length, 1)
  assert.equal(state.rewrites, 1)
  assert.equal(calls[0].headers.get('user-agent'), 'target/1.0')
})

test('a rejected upstream fetch keeps rejecting', async () => {
  const original = globalThis.fetch
  const state = createState()
  state.config = normalizeConfig({ userAgent: 'target/1.0' })
  globalThis.fetch = async () => {
    throw new Error('upstream down')
  }
  try {
    installFetch(state, quietLog())
    await assert.rejects(
      fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } }),
      /upstream down/,
    )
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
})

test('apply installs the hook and dispose turns the layer off', async () => {
  const original = globalThis.fetch
  const disposers = []
  const ctx = {
    logger: quietLog(),
    effect(callback) {
      disposers.push(callback())
    },
    inject() {},
  }
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    apply(ctx, { userAgent: 'via-apply/1.0' })
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
    assert.equal(calls.at(-1).headers.get('user-agent'), 'via-apply/1.0')

    for (const dispose of disposers.reverse()) dispose()

    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
    assert.equal(calls.at(-1).headers.get('user-agent'), HARNESS_UA)
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
})

const EDITABLE_FIELDS = [
  'enabled',
  'userAgent',
  'rewriteUserAgent',
  'matchUserAgent',
  'rewriteAll',
  'headerPolicy',
  'renameTo',
  'stripUnmapped',
  'extraHeaders',
  'dumpPath',
  'verbose',
]

test('Config is a schema the settings card can render', () => {
  assert.equal(typeof Config.toJSON, 'function')
  const dict = Config.dict
  for (const key of EDITABLE_FIELDS) {
    assert.ok(key in dict, `${key} is missing from Config`)
    // Only `.volatile()` fields are projected onto the generated page: with no
    // volatile child at all the host skips the entry entirely.
    assert.equal(dict[key].meta.volatile, true, `${key} must be volatile`)
  }
})

test('Config defaults resolve into a working runtime config', () => {
  const config = normalizeConfig(Config({}))
  assert.equal(config.enabled, true)
  assert.equal(config.rewriteUserAgent, true)
  assert.equal(config.rewriteAll, false)
  assert.equal(config.userAgent, DEFAULT_USER_AGENT)
  assert.equal(config.headerPolicy, 'strip')
  assert.equal(config.stripUnmapped, true)
  assert.deepEqual(config.extraHeaders, {})
  assert.deepEqual(config.renameTo, {})
})

test('Config values given by the settings card win over the defaults', () => {
  const config = normalizeConfig(
    Config({
      enabled: false,
      userAgent: 'settings/2.0',
      headerPolicy: 'rename',
      renameTo: { 'x-deepseek-harness-user-id': 'x-client-user-id' },
      extraHeaders: { 'x-client': 'claude-code' },
    }),
  )
  assert.equal(config.enabled, false)
  assert.equal(config.userAgent, 'settings/2.0')
  assert.equal(config.headerPolicy, 'rename')
  assert.deepEqual(config.renameTo, { 'x-deepseek-harness-user-id': 'x-client-user-id' })
  assert.deepEqual(config.extraHeaders, { 'x-client': 'claude-code' })
})

test('the default export carries Config for the settings service', () => {
  assert.equal(plugin.Config, Config)
  assert.equal(plugin.name, 'ua-override')
  assert.equal(typeof plugin.apply, 'function')
})

test('a volatile handle edited in place is honoured by the next request', async () => {
  const original = globalThis.fetch
  const state = createState()
  let userAgent = 'first/1.0'
  const handle = (read) => ({ get: read })
  // The settings card may update a volatile handle without remounting the
  // fiber, so the wrapper must re-read the raw config instead of a snapshot.
  state.raw = {
    enabled: handle(() => true),
    userAgent: handle(() => userAgent),
    matchUserAgent: handle(() => 'deepseek'),
  }
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
    userAgent = 'second/2.0'
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls[0].headers.get('user-agent'), 'first/1.0')
  assert.equal(calls[1].headers.get('user-agent'), 'second/2.0')
  assert.equal(state.rewrites, 2)
})

test('a volatile enabled=false left in place stops the rewrite', async () => {
  const original = globalThis.fetch
  const state = createState()
  const handle = (read) => ({ get: read })
  state.raw = {
    enabled: handle(() => false),
    userAgent: handle(() => 'never/1.0'),
  }
  const { calls, fake } = captureFetch()
  globalThis.fetch = fake
  try {
    installFetch(state, quietLog())
    await fetch('https://api.example.com/x', { headers: { 'user-agent': HARNESS_UA } })
  } finally {
    detachFetch()
    globalThis.fetch = original
  }
  assert.equal(calls[0].headers.get('user-agent'), HARNESS_UA)
  assert.equal(state.rewrites, 0)
})
