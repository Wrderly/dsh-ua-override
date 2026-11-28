/**
 * End-to-end smoke test: start a loopback HTTP server, install the fetch hook,
 * issue real requests through undici's fetch, and record what the server
 * actually received. Writes `smoke-report.json` (this sandbox cannot capture
 * stdout, so the result goes to a file).
 *
 * Run: node scripts/smoke.mjs
 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

import { normalizeConfig } from '../lib/policy.js'
import { createState, installFetch } from '../lib/index.js'

const HARNESS_UA = 'deepseek-harness/0.2.2-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)'
const TARGET_UA = 'claude-code/2.0.0'

const received = []
const server = createServer((request, response) => {
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    received.push({
      path: request.url,
      method: request.method,
      headers: request.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

const original = globalThis.fetch
const state = createState()
state.config = normalizeConfig({ userAgent: TARGET_UA })

const report = { base, steps: [], received: [], state: null }

try {
  installFetch(state, { info() {}, warn() {}, error() {}, debug() {} })

  // 1. Plain init.headers, mimicking what dsh-llm-deepseek sends.
  const first = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'user-agent': HARNESS_UA,
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-deepseek-harness-user-id': 'user-123',
      'x-deepseek-harness-session-id': 'session-456',
    },
    body: '{"a":1}',
  })
  report.steps.push({ step: 'init.headers', status: first.status })

  // 2. Request object, mimicking a caller that already built one.
  const request = new Request(`${base}/v1/request`, {
    method: 'POST',
    headers: { 'user-agent': HARNESS_UA, 'x-deepseek-harness-user-id': 'user-123' },
    body: '{"b":2}',
  })
  const second = await fetch(request)
  report.steps.push({ step: 'Request object', status: second.status })

  // 3. Unrelated traffic must survive untouched.
  const third = await fetch(`${base}/npm/package`, {
    headers: { 'user-agent': 'curl/8.5.0' },
  })
  report.steps.push({ step: 'unrelated UA', status: third.status })

  // 4. Hot switch off: the same request must now go out unchanged.
  state.enabled = false
  const fourth = await fetch(`${base}/off`, { headers: { 'user-agent': HARNESS_UA } })
  report.steps.push({ step: 'enabled=false', status: fourth.status })
  state.enabled = true
} catch (error) {
  report.error = error instanceof Error ? `${error.message}\n${error.stack}` : String(error)
} finally {
  const holder = globalThis[Symbol.for('ua-override.fetch')]
  if (holder && typeof holder.detach === 'function') holder.detach()
  globalThis.fetch = original
  await new Promise((resolve) => server.close(resolve))
  report.received = received
  report.state = {
    rewrites: state.rewrites,
    headerChanges: state.headerChanges,
    last: state.last,
    lastError: state.lastError,
  }
  writeFileSync(new URL('../smoke-report.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`)
}
