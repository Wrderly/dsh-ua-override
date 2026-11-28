/**
 * Pure helpers for `ua-override`.
 *
 * The plugin rewrites the outbound `User-Agent` — and optionally the DSH
 * attribution headers — at the `globalThis.fetch` boundary. That boundary is
 * the only place every provider request passes through *after* the adapter has
 * assembled its headers bag, which is also why nothing here touches
 * `APP_IDENTITY` (mutating it would leak into the model catalog and telemetry).
 */

/** Default replacement identity — deliberately generic, override per profile. */
export const DEFAULT_USER_AGENT = 'claude-code/2.0.0'

/** Default filter: requests that still look like they belong to this harness. */
export const DEFAULT_MATCH = 'deepseek[\\s_-]*harness'

/** Headers DSH adds for its own attribution. */
export const ATTRIBUTION_HEADER = /^x-deepseek-harness-/i

/** Supported attribution-header treatments. */
export const HEADER_POLICIES = ['strip', 'keep', 'rename']

function readValue(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
}

function asMap(value) {
  const source = readValue(value)
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return {}
  const out = {}
  for (const [key, raw] of Object.entries(source)) {
    const name = String(key).trim().toLowerCase()
    const text = readValue(raw)
    if (name === '' || typeof text !== 'string') continue
    out[name] = text
  }
  return out
}

/**
 * Compile the `matchUserAgent` pattern.
 * An empty pattern yields `null`, which means "match every request".
 * @param {unknown} pattern
 * @returns {{ matcher: RegExp | null, error: string | null }}
 */
export function compileMatcher(pattern) {
  if (typeof pattern !== 'string' || pattern.trim() === '') return { matcher: null, error: null }
  try {
    return { matcher: new RegExp(pattern.trim(), 'i'), error: null }
  } catch (error) {
    return { matcher: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Normalize a raw Cordis entry config into the shape the fetch wrapper reads.
 * Accepts schemastery-style values (anything exposing `.get()`), because the
 * profile patch and the settings UI hand config through different paths.
 * @param {unknown} raw
 */
export function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const read = (key) => readValue(source[key])

  const userAgentRaw = read('userAgent')
  const userAgent =
    typeof userAgentRaw === 'string' && userAgentRaw.trim() !== ''
      ? userAgentRaw.trim()
      : DEFAULT_USER_AGENT

  const matchRaw = read('matchUserAgent')
  const matchUserAgent = typeof matchRaw === 'string' ? matchRaw.trim() : DEFAULT_MATCH
  const compiled = compileMatcher(matchUserAgent)
  const fallback = compileMatcher(DEFAULT_MATCH)

  const policyRaw = String(read('headerPolicy') ?? 'strip').trim().toLowerCase()

  return {
    enabled: read('enabled') !== false,
    userAgent,
    rewriteUserAgent: read('rewriteUserAgent') !== false,
    rewriteAll: read('rewriteAll') === true,
    matchUserAgent,
    matcher: compiled.error === null ? compiled.matcher : fallback.matcher,
    matcherError: compiled.error,
    headerPolicy: HEADER_POLICIES.includes(policyRaw) ? policyRaw : 'strip',
    renameTo: asMap(read('renameTo')),
    stripUnmapped: read('stripUnmapped') !== false,
    extraHeaders: asMap(read('extraHeaders')),
    dumpPath: typeof read('dumpPath') === 'string' ? read('dumpPath').trim() : '',
    verbose: read('verbose') === true,
  }
}

/**
 * Whether the current `user-agent` should be replaced.
 * `rewriteAll` wins; otherwise a request is only touched when its UA still
 * carries the harness token, so unrelated outbound traffic is left alone.
 * @param {string | null | undefined} userAgent
 * @param {ReturnType<typeof normalizeConfig>} config
 */
export function shouldRewriteUserAgent(userAgent, config) {
  if (config.rewriteAll) return true
  if (typeof userAgent !== 'string' || userAgent === '') return false
  return config.matcher === null ? true : config.matcher.test(userAgent)
}

/**
 * Apply the UA + attribution-header policy to one request's `Headers` in place.
 * @param {Headers} headers
 * @param {ReturnType<typeof normalizeConfig>} config
 * @returns {{
 *   changed: boolean,
 *   uaBefore: string | null,
 *   uaAfter: string | null,
 *   stripped: string[],
 *   renamed: string[],
 *   extra: string[],
 * }}
 */
export function applyHeaderPolicy(headers, config) {
  const result = {
    changed: false,
    uaBefore: null,
    uaAfter: null,
    stripped: [],
    renamed: [],
    extra: [],
  }

  const uaBefore = headers.get('user-agent')
  result.uaBefore = uaBefore
  result.uaAfter = uaBefore
  if (
    config.rewriteUserAgent &&
    uaBefore !== config.userAgent &&
    shouldRewriteUserAgent(uaBefore, config)
  ) {
    headers.set('user-agent', config.userAgent)
    result.uaAfter = config.userAgent
    result.changed = true
  }

  const names = [...headers.keys()].filter((name) => ATTRIBUTION_HEADER.test(name))
  if (config.headerPolicy === 'strip') {
    for (const name of names) {
      headers.delete(name)
      result.stripped.push(name)
    }
  } else if (config.headerPolicy === 'rename') {
    for (const name of names) {
      const value = headers.get(name)
      const target = config.renameTo[name]
      headers.delete(name)
      if (typeof target === 'string' && target !== '') {
        headers.set(target, value ?? '')
        result.renamed.push(`${name}->${target}`)
      } else if (!config.stripUnmapped) {
        headers.set(name, value ?? '')
      } else {
        result.stripped.push(name)
      }
    }
  }
  if (result.stripped.length > 0 || result.renamed.length > 0) result.changed = true

  for (const [name, value] of Object.entries(config.extraHeaders)) {
    if (headers.get(name) === value) continue
    headers.set(name, value)
    result.extra.push(name)
    result.changed = true
  }

  return result
}
