/**
 * ua-override — client half.
 *
 * The Plugins page only renders a configuration card for a plugin that ships
 * one: the Host publishes the entry's Config schema, and the plugin's own
 * client module registers the card into a slot. This module fills
 * `plugins.bundle.config` (keyed by the package name, on the package's page)
 * and `plugins.row.config` (keyed `"<package>#<row id>"`, on the row page).
 *
 * The card is built from the same primitives the official settings pages use,
 * so it inherits their frame, typography, save/discard flow and states instead
 * of restyling a form of its own.
 *
 * It ships as a `window.__ModuleLoader__` factory because that is how the Web
 * client loads a plugin's client half.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ua-override',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const react = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = react.createElement

    const { SettingsForm, SettingsValueField, Switch, SettingsFormModel } = primitives

    const NS = 'ua-override'
    const PACKAGE = 'dsh-ua-override'

    /** Header-policy choices: value plus the short button label it renders. */
    const POLICY_OPTIONS = [
      ['strip', '删除'],
      ['keep', '保留'],
      ['rename', '改名'],
    ]

    /** name, kind, label, hint — the eleven fields the Host Config publishes. */
    const FIELDS = [
      ['enabled', 'switch', '启用改写', '关闭后所有请求按原样发出。'],
      ['userAgent', 'text', '目标 User-Agent', '例如 claude-code/2.0.0。只在当前 UA 命中下面的正则时替换。'],
      ['rewriteUserAgent', 'switch', '改写 User-Agent', '关闭后只处理归属头，UA 保持原样。'],
      ['matchUserAgent', 'text', '匹配当前 UA 的正则', '默认 deepseek[\\s_-]*harness；留空表示匹配任意 UA。'],
      ['rewriteAll', 'switch', '忽略 UA 匹配，改写全部请求', '打开后凡是 http(s) 请求都会被改写。'],
      ['headerPolicy', 'select', '归属头策略', 'strip 删除 x-deepseek-harness-* 归属头；keep 原样保留；rename 改用下面的自定义头名。'],
      ['renameTo', 'json', '自定义头名（JSON 对象）', '策略为 rename 时使用，例如 {"x-deepseek-harness-user-id": "x-u"}。'],
      ['stripUnmapped', 'switch', 'rename 时删除未映射的归属头', '关闭后未映射的头保持原名。'],
      ['extraHeaders', 'json', '附加请求头（JSON 对象）', '例如 {"x-app": "ua-override"}，会覆盖同名头。'],
      ['dumpPath', 'text', '请求日志文件', '留空则不写日志；每次改写追加一行 JSON。'],
      ['verbose', 'switch', '详细日志', '把每次改写记到宿主日志。'],
    ]

    /** The copy the shared form frame expects. */
    const LABELS = {
      unavailable: '宿主还没有发布这个插件的配置（设置命名空间 ua-override），暂时没有可编辑的表单。',
      readOnly: '当前配置是只读的：没有可写的 configEditor。',
      saveFailed: '宿主拒绝了这次写入，改动已保留，请修正后重试。',
      save: '保存',
      saving: '保存中…',
      overridden: '已覆盖默认值',
      reset: '恢复默认',
      invalidNumber: '请输入数字。',
      invalidJson: 'JSON 格式不正确：需要一个对象。',
    }

    /** A text field: exactly what the official pages use. */
    const textField = (name) => primitives.settingsTextField(name)

    /** A boolean field staged through the same text channel as everything else. */
    const boolField = (name) => ({
      field: name,
      format: (value) => (value === true ? 'true' : value === false ? 'false' : ''),
      parse: (text) => {
        const trimmed = String(text).trim()
        if (trimmed === 'true') return { kind: 'set', value: true }
        if (trimmed === 'false') return { kind: 'set', value: false }
        return undefined
      },
    })

    /** A dict field edited as pretty-printed JSON; blank clears it. */
    const jsonField = (name) => ({
      field: name,
      format: (value) => JSON.stringify(value ?? {}, null, 2),
      parse: (text) => {
        const trimmed = String(text).trim()
        if (trimmed === '') return { kind: 'clear' }
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
          return { kind: 'set', value: parsed }
        } catch {
          return undefined
        }
      },
    })

    const SPECS = FIELDS.map(([name, kind]) =>
      kind === 'json' ? jsonField(name) : kind === 'switch' ? boolField(name) : textField(name),
    )

    /**
     * The card's staged form over the entry's shared configuration scope: the
     * same `SettingsFormModel` the official pages drive, so save, discard,
     * overridden markers and invalid input all behave alike.
     */
    class CardController {
      constructor(scope) {
        this.form = new SettingsFormModel(scope, SPECS)
        this.store = this.form.bind(() => this.projection())
      }

      projection() {
        const state = { ...this.form.shell() }
        for (const [name] of FIELDS) state[name] = this.form.field(name)
        return state
      }

      inject() {
        return { hooks: { uaCard: this.store }, ...this.form.actions() }
      }

      dispose() {
        this.form.dispose()
      }
    }

    const styles = {
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '16px',
        padding: '10px 0',
      },
      rowText: { minWidth: '0' },
      rowLabel: { fontSize: '13px', fontWeight: 500, lineHeight: 1.4 },
      hint: { margin: '4px 0 0', fontSize: '12px', lineHeight: 1.5, opacity: 0.65 },
      // The policy chooser is a row of in-page buttons, never a native select:
      // the popup of a native select is painted by the platform, so its option
      // colors are not ours to set.
      policyRow: { display: 'inline-flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' },
      policyButton: {
        font: 'inherit',
        fontSize: '13px',
        lineHeight: '20px',
        padding: '5px 14px',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        border: '0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.35))',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary, inherit)',
        cursor: 'pointer',
      },
      policyButtonSelected: {
        background: 'var(--dsw-alias-bg-module-platform, rgba(128, 128, 128, 0.16))',
        borderColor: 'var(--dsw-alias-border-selected, rgba(128, 128, 128, 0.6))',
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      policyButtonDisabled: { opacity: 0.5, cursor: 'not-allowed' },
      group: { padding: '4px 0 2px' },
      divider: {
        height: '1px',
        background: 'rgba(128, 128, 128, 0.18)',
        margin: '6px 0',
        border: '0',
      },
    }

    /** One boolean row: a native switch plus the label and hint beside it. */
    function SwitchRow(props) {
      const field = props.field ?? {}
      return h(
        'div',
        { style: styles.row },
        h(
          'div',
          { style: styles.rowText },
          h('div', { style: styles.rowLabel }, props.label),
          props.hint === undefined ? null : h('p', { style: styles.hint }, props.hint),
        ),
        h(Switch, {
          checked: String(field.text ?? '').trim() === 'true',
          label: props.label,
          disabled: props.disabled,
          onChange: (checked) => props.edit(props.name, checked ? 'true' : 'false'),
        }),
      )
    }

    /**
     * The header-policy chooser: three in-page buttons over the three policies.
     * A native select was replaced because the platform paints its popup, which
     * left the options unreadable in the dark theme.
     */
    function PolicyRow(props) {
      const current = String(props.field?.text ?? 'strip').trim()
      return h(
        'div',
        { style: styles.group },
        h('div', { style: styles.rowLabel }, props.label),
        h(
          'div',
          { style: styles.policyRow, role: 'group', 'aria-label': props.label },
          ...POLICY_OPTIONS.map(([value, text]) => {
            const selected = current === value
            return h(
              'button',
              {
                key: value,
                type: 'button',
                'aria-pressed': selected,
                disabled: props.disabled,
                style: {
                  ...styles.policyButton,
                  ...(selected ? styles.policyButtonSelected : {}),
                  ...(props.disabled ? styles.policyButtonDisabled : {}),
                },
                onClick: () => props.edit(props.name, value),
              },
              text,
            )
          }),
        ),
        props.hint === undefined ? null : h('p', { style: styles.hint }, props.hint),
      )
    }

    /** One text/JSON field, rendered by the shared value field. */
    function ValueRow(props) {
      const field = props.field ?? {}
      const json = props.kind === 'json'
      return h(SettingsValueField, {
        id: `ua-override-${props.name}`,
        label: props.label,
        hint: props.hint,
        overriddenLabel: LABELS.overridden,
        resetLabel: LABELS.reset,
        invalidLabel: json ? LABELS.invalidJson : LABELS.invalidNumber,
        multiline: json,
        invalid: field.invalid === true,
        text: field.text ?? '',
        overridden: field.overridden === true,
        disabled: props.disabled,
        onEdit: (text) => props.edit(props.name, text),
        onReset: () => props.resetField(props.name),
      })
    }

    /**
     * Render the card for the view the Plugins page asks for.
     * @param props - view, copy-free labels, the form snapshot and its actions.
     */
    function SettingsCard(props) {
      const read = props.useUaCard ?? (() => ({}))
      const state = read((snapshot) => snapshot)
      if (props.view === 'summary') {
        const target = state.userAgent?.text ?? ''
        const enabled = String(state.enabled?.text ?? '').trim() === 'true'
        return enabled ? `把 harness 请求的 UA 改写成 ${target || '（未设置）'}` : '未启用：请求按原样发出'
      }
      const disabled = state.writable === false || state.saving === true
      const field = (name) => state[name] ?? {}
      return h(
        SettingsForm,
        {
          labels: LABELS,
          state,
          onSave: props.save,
          onDiscard: props.discard,
        },
        h(SwitchRow, {
          name: 'enabled',
          label: FIELDS[0][2],
          hint: FIELDS[0][3],
          field: field('enabled'),
          disabled,
          edit: props.edit,
        }),
        h(ValueRow, {
          name: 'userAgent',
          label: FIELDS[1][2],
          hint: FIELDS[1][3],
          field: field('userAgent'),
          disabled,
          edit: props.edit,
          resetField: props.resetField,
        }),
        h(SwitchRow, {
          name: 'rewriteUserAgent',
          label: FIELDS[2][2],
          hint: FIELDS[2][3],
          field: field('rewriteUserAgent'),
          disabled,
          edit: props.edit,
        }),
        h('hr', { style: styles.divider }),
        h(ValueRow, {
          name: 'matchUserAgent',
          label: FIELDS[3][2],
          hint: FIELDS[3][3],
          field: field('matchUserAgent'),
          disabled,
          edit: props.edit,
          resetField: props.resetField,
        }),
        h(SwitchRow, {
          name: 'rewriteAll',
          label: FIELDS[4][2],
          hint: FIELDS[4][3],
          field: field('rewriteAll'),
          disabled,
          edit: props.edit,
        }),
        h('hr', { style: styles.divider }),
        h(PolicyRow, {
          name: 'headerPolicy',
          label: FIELDS[5][2],
          hint: FIELDS[5][3],
          field: field('headerPolicy'),
          disabled,
          edit: props.edit,
        }),
        h(ValueRow, {
          name: 'renameTo',
          kind: 'json',
          label: FIELDS[6][2],
          hint: FIELDS[6][3],
          field: field('renameTo'),
          disabled,
          edit: props.edit,
          resetField: props.resetField,
        }),
        h(SwitchRow, {
          name: 'stripUnmapped',
          label: FIELDS[7][2],
          hint: FIELDS[7][3],
          field: field('stripUnmapped'),
          disabled,
          edit: props.edit,
        }),
        h('hr', { style: styles.divider }),
        h(ValueRow, {
          name: 'extraHeaders',
          kind: 'json',
          label: FIELDS[8][2],
          hint: FIELDS[8][3],
          field: field('extraHeaders'),
          disabled,
          edit: props.edit,
          resetField: props.resetField,
        }),
        h(ValueRow, {
          name: 'dumpPath',
          label: FIELDS[9][2],
          hint: FIELDS[9][3],
          field: field('dumpPath'),
          disabled,
          edit: props.edit,
          resetField: props.resetField,
        }),
        h(SwitchRow, {
          name: 'verbose',
          label: FIELDS[10][2],
          hint: FIELDS[10][3],
          field: field('verbose'),
          disabled,
          edit: props.edit,
        }),
      )
    }

    /**
     * The namespace the Host actually published for this plugin. The row id is
     * the expected name; prefixed or suffixed forms are accepted so the card
     * keeps working when the loader entry id differs.
     */
    function resolveNamespace(ctx) {
      try {
        const directory = ctx.configForms.describe?.()
        const snapshot = directory?.getSnapshot?.()
        const namespaces = snapshot?.view?.namespaces ?? []
        const names = namespaces.map((entry) => entry.ns)
        for (const candidate of [NS, `include:${NS}`]) {
          if (names.includes(candidate)) return candidate
        }
        const match = names.find((name) => name === NS || name.endsWith(`:${NS}`))
        if (match !== undefined) return match
      } catch {
        // A missing directory is not fatal: the plain name is still worth a try.
      }
      return NS
    }

    const name = 'dsh-ua-override-client'
    const inject = ['slots', 'configForms', 'locale']

    function apply(ctx) {
      const scope = () => ctx.configForms.get(resolveNamespace(ctx))
      // One controller per scope: a card outlives a single render, and the
      // staged edits must survive the page's own re-renders.
      let controller
      const card = () => {
        const current = scope()
        if (controller === undefined || controller.scope !== current) {
          controller?.dispose()
          controller = new CardController(current)
          controller.scope = current
        }
        return controller
      }
      const face = () => card().inject()
      const disposers = []
      // The package's page: the bundle page hands the card no form, so the card
      // reads the shared form service itself.
      disposers.push(
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: PACKAGE, inject: face },
            SettingsCard,
          ),
        ),
      )
      // The row page: the manager may hand `{ state, mutate }`; the card reads
      // the shared form service itself and drives it through the model.
      disposers.push(
        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            { name: 'plugins.row.config', key: `${PACKAGE}#${NS}`, inject: face },
            SettingsCard,
          ),
        ),
      )
      ctx.effect(
        () => () => {
          controller?.dispose()
          controller = undefined
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // A slot that is already gone needs no teardown.
            }
          }
        },
        'ua-override: settings card',
      )
    }

    exports.name = name
    exports.inject = inject
    exports.apply = apply
    exports.NS = NS
    exports.PACKAGE = PACKAGE
    exports.SettingsCard = SettingsCard

    return module.exports
  },
})
