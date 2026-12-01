import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * The client half is a `window.__ModuleLoader__` factory, so the test installs a
 * loader that captures the factory, hands it stubbed `require` results, and then
 * drives `apply` against a fake slot registry.
 */

function loadClient() {
  const loaded = []
  globalThis.window = {
    __ModuleLoader__: {
      load(entry) {
        loaded.push(entry)
      },
    },
  }
  const url = new URL('../lib/client.js', import.meta.url)
  return import(`${url.href}?loader=${Math.random()}`).then(() => {
    assert.equal(loaded.length, 1, 'the bundle registers exactly one module')
    return loaded[0]
  })
}

const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: 'Fragment',
  useMemo: (factory) => factory(),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
}

/** A `SettingsFormModel` stand-in with the same surface the card relies on. */
class FakeSettingsFormModel {
  constructor(scope, specs) {
    this.scope = scope
    this.specs = new Map(specs.map((spec) => [spec.field, spec]))
    this.staged = new Map()
    this.listeners = new Set()
    this.saving = false
    this.failed = false
  }

  bind(project) {
    const store = {
      snapshot: project(),
      set: (next) => {
        store.snapshot = next
      },
      getSnapshot: () => store.snapshot,
      subscribe: (listener) => {
        store.listeners.push(listener)
        return () => {}
      },
      listeners: [],
    }
    this.listeners.add(() => store.set(project()))
    return store
  }

  shell() {
    const snapshot = this.scope.getSnapshot()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable !== false,
      dirty: this.staged.size > 0,
      invalid: false,
      saving: this.saving,
      failed: this.failed,
    }
  }

  field(name) {
    const spec = this.specs.get(name)
    const staged = this.staged.get(name)
    if (staged !== undefined) return { text: staged.text, overridden: true, invalid: false }
    const snapshot = this.scope.getSnapshot()
    const value = snapshot.value?.[name]
    return { text: spec.format(value), overridden: false, invalid: false }
  }

  actions() {
    return {
      edit: (name, text) => {
        this.staged.set(name, { text })
        for (const listener of this.listeners) listener()
      },
      resetField: (name) => {
        const snapshot = this.scope.getSnapshot()
        this.staged.set(name, { text: this.specs.get(name).format(snapshot.base?.[name]) })
        for (const listener of this.listeners) listener()
      },
      save: async () => true,
      discard: () => {
        this.staged.clear()
        for (const listener of this.listeners) listener()
      },
    }
  }

  dispose() {
    this.listeners.clear()
  }
}

/** The primitives the card renders with, reduced to inspectable elements. */
const primitivesStub = {
  settingsTextField: (name) => ({
    field: name,
    format: (value) => (value === undefined || value === null ? '' : String(value)),
    parse: (text) => (String(text).trim() === '' ? { kind: 'clear' } : { kind: 'set', value: String(text) }),
  }),
  SettingsFormModel: FakeSettingsFormModel,
  SettingsForm: 'SettingsForm',
  SettingsValueField: 'SettingsValueField',
  Switch: 'Switch',
}

/** Expand function components with the stubbed hooks so their output is inspectable. */
function render(node) {
  if (node === null || node === undefined) return node
  if (Array.isArray(node)) return node.map(render)
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') return render(node.type(node.props ?? {}))
  return { ...node, children: (node.children ?? []).map(render) }
}

function fakeScope(values = {}) {
  const value = {
    enabled: true,
    userAgent: 'claude-code/2.0.0',
    rewriteUserAgent: true,
    matchUserAgent: 'deepseek[\\s_-]*harness',
    rewriteAll: false,
    headerPolicy: 'strip',
    renameTo: {},
    stripUnmapped: true,
    extraHeaders: {},
    dumpPath: '',
    verbose: false,
    ...values,
  }
  return {
    subscribe: () => () => {},
    getSnapshot: () => ({ status: 'ready', writable: true, value, base: value, user: {} }),
    mutate: async () => true,
  }
}

function fakeContext(registrations, scope) {
  return {
    slots: {
      inject(_name, callback) {
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    configForms: {
      describe: () => ({ getSnapshot: () => ({ view: { namespaces: [{ ns: 'ua-override' }] } }) }),
      get: () => scope,
    },
    effect(factory) {
      const dispose = factory()
      return () => dispose?.()
    },
  }
}

function load({ scope = fakeScope() } = {}) {
  return loadClient().then((entry) => {
    const exports = entry.factory((specifier) => {
      if (specifier === 'react') return reactStub
      if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
      throw new Error(`unexpected require ${specifier}`)
    })
    const registrations = []
    exports.apply(fakeContext(registrations, scope))
    return { entry, exports, registrations }
  })
}

test('the client bundle exports the module shape the loader expects', async () => {
  const { entry, exports } = await load()
  assert.equal(entry.id, 'dsh-ua-override')
  assert.equal(exports.name, 'dsh-ua-override-client')
  assert.deepEqual(exports.inject, ['slots', 'configForms', 'locale'])
  assert.equal(typeof exports.apply, 'function')
  assert.equal(exports.NS, 'ua-override')
})

test('apply registers the bundle card and the row card for ua-override', async () => {
  const { registrations } = await load()
  const slots = registrations.map((item) => item.options.name).sort()
  assert.deepEqual(slots, ['plugins.bundle.config', 'plugins.row.config'])

  const bundle = registrations.find((item) => item.options.name === 'plugins.bundle.config')
  assert.equal(bundle.options.key, 'dsh-ua-override')
  const injected = bundle.options.inject()
  assert.equal(typeof injected.hooks.uaCard.getSnapshot, 'function')
  assert.equal(typeof injected.edit, 'function')
  assert.equal(typeof injected.save, 'function')

  const row = registrations.find((item) => item.options.name === 'plugins.row.config')
  assert.equal(row.options.key, 'dsh-ua-override#ua-override')
  assert.equal(typeof row.component, 'function')
})

/** The props the Plugins page hands the card: the injected face plus its hooks. */
function cardProps(injected) {
  return {
    ...injected,
    useUaCard: (selector) => selector(injected.hooks.uaCard.getSnapshot()),
  }
}

test('the summary view names the target User-Agent', async () => {
  const { registrations } = await load()
  const card = registrations[0].component
  const injected = registrations[0].options.inject()
  const summary = render(card({ view: 'summary', ...cardProps(injected) }))
  assert.match(String(summary), /claude-code\/2\.0\.0/)
})

test('the page view renders every field through the shared form frame', async () => {
  const { registrations } = await load()
  const card = registrations[0].component
  const injected = registrations[0].options.inject()
  const tree = render(card({ view: 'page', ...cardProps(injected) }))
  const text = JSON.stringify(tree)

  assert.equal(tree.type, 'SettingsForm')
  for (const label of [
    '启用改写',
    '目标 User-Agent',
    '改写 User-Agent',
    '匹配当前 UA 的正则',
    '忽略 UA 匹配，改写全部请求',
    '归属头策略',
    '自定义头名（JSON 对象）',
    'rename 时删除未映射的归属头',
    '附加请求头（JSON 对象）',
    '请求日志文件',
    '详细日志',
  ]) {
    assert.ok(text.includes(label), `missing label ${label}`)
  }
  assert.ok(text.includes('保存'))
  // Text fields render through the shared value field, not a bare input.
  assert.ok(text.includes('SettingsValueField'))
  // JSON fields show pretty-printed objects.
  assert.ok(text.includes('renameTo') || text.includes('&#x27;'))
})

test('typing into a field stages an edit on the shared model', async () => {  const { registrations } = await load()
  const injected = registrations[0].options.inject()
  injected.edit('userAgent', 'other/1.0')
  const snapshot = injected.hooks.uaCard.getSnapshot()
  assert.equal(snapshot.userAgent.text, 'other/1.0')
  assert.equal(snapshot.userAgent.overridden, true)
})

test('the header policy is chosen with in-page buttons, not a native select', async () => {
  const { registrations } = await load({ scope: fakeScope({ headerPolicy: 'keep' }) })
  const card = registrations[0].component
  const injected = registrations[0].options.inject()
  const tree = render(card({ view: 'page', ...cardProps(injected) }))

  const nodes = []
  const walk = (node) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (typeof node !== 'object') return
    nodes.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)

  // A native select's popup is painted by the platform, so it is not used.
  assert.equal(nodes.some((node) => node.type === 'select'), false)
  const buttons = nodes.filter((node) => node.type === 'button')
  assert.deepEqual(buttons.map((node) => node.children.join('')), ['删除', '保留', '改名'])
  assert.deepEqual(buttons.map((node) => node.props['aria-pressed']), [false, true, false])
  assert.ok(buttons.every((node) => node.props.type === 'button'))

  buttons[2].props.onClick()
  assert.equal(injected.hooks.uaCard.getSnapshot().headerPolicy.text, 'rename')
  assert.equal(injected.hooks.uaCard.getSnapshot().headerPolicy.overridden, true)
})
