import { createController } from './controller.mjs'
import { locateChange } from './editor.mjs'
import { createSessionPicker } from './session-picker.mjs'
import { createSkillsView } from './skills-ui.mjs'
import { createPanelSettings } from './panel-settings-ui.mjs'
import css from './sidebar.css'
import skillsCSS from './skills.css'
import pickerCSS from './session-picker.css'
import settingsCSS from './settings.css'
import lookCSS from './settings-look.css'

const panelName = 'codex-sidebar'
const scopes = [
  ['auto', '自动'], ['selection', '选区'], ['cursor', '光标处'],
  ['document', '整篇'], ['read', '仅问答'],
]
const scopeLabels = Object.fromEntries(scopes)

function createPanel(ctx, controller) {
  const { state, send, stop, newChat, removeSelection, selectScope, useScope } = controller
  const { h, nextTick, ref, watch } = ctx.lib.vue
  const SessionPicker = createSessionPicker(ctx, controller)

  function locate(commit, change) {
    try { locateChange(ctx, commit, change) } catch (error) { state.error = error.message }
  }

  function renderEntry(entry) {
    if (entry.kind === 'boundary') {
      return h('div', { class: 'mdai-session-boundary', key: entry.id }, entry.text)
    }
    if (entry.kind === 'commit') {
      return h('details', { class: 'mdai-commit', key: entry.id, open: state.settings.expandTools }, [
        h('summary', `已修改 · ${entry.changes.length} 处 · 查看差异`),
        ...entry.changes.map(change => h('div', { class: 'mdai-change', key: change.newStart }, [
          h('button', { type: 'button', onClick: () => locate(entry, change) }, `定位到第 ${change.line} 行`),
          change.expected ? h('pre', { class: 'mdai-del', 'aria-label': '原文' }, change.expected) : null,
          change.text ? h('pre', { class: 'mdai-add', 'aria-label': '修改后' }, change.text) : null,
        ])),
      ])
    }
    const thought = state.settings.showThinking && entry.thought
    if (entry.kind === 'assistant' && !entry.text && !entry.status && !thought) return null
    return h('article', { class: `mdai-message mdai-${entry.kind}`, key: entry.id }, [
      entry.kind === 'user' ? h('div', { class: 'mdai-meta' }, entry.target) : null,
      thought ? h('details', { class: 'mdai-thinking' }, [
        h('summary', '查看思考'), h('div', { class: 'mdai-text' }, thought),
      ]) : null,
      entry.text ? h('div', { class: 'mdai-text' }, entry.text) : null,
      entry.status ? h('div', { class: 'mdai-meta', role: 'status' }, entry.status) : null,
    ])
  }

  return {
    name: 'CodexSidebar',
    setup() {
      const transcript = ref(null)
      const input = ref(null)
      const root = ref(null)
      const skills = createSkillsView(ctx, {
        state,
        run: (name, instruction) => send({ skillName: name, instruction }),
        input,
      })
      const settings = createPanelSettings(ctx, controller, skills, input, root)
      function stayAtEnd() {
        const el = transcript.value
        if (!el || el.scrollHeight - el.scrollTop - el.clientHeight > 120) return
        nextTick(() => { el.scrollTop = el.scrollHeight })
      }
      watch(() => state.conversation?.entries.map(entry => [entry.id, entry.text, entry.status, entry.thought]), stayAtEnd,
        { flush: 'pre' })
      watch(() => [state.conversation?.uri, state.agentId], () => nextTick(() => {
        if (transcript.value) transcript.value.scrollTop = transcript.value.scrollHeight
      }))
      watch(() => state.running, running => {
        if (!running || !state.settings.scrollOnSend) return
        void nextTick(() => {
          if (transcript.value) transcript.value.scrollTop = transcript.value.scrollHeight
        })
      })
      function onSend(event) {
        event?.preventDefault()
        if (!state.settingsReady || state.settingsSaving || state.running || state.agentSwitching || state.modelBusy || !state.active) return
        if (!skills.sendDraft()) void send()
        input.value?.focus()
      }
      return () => {
        if (settings.open.value) {
          return h('section', { ref: root, class: 'mdai-sidebar', 'aria-label': 'Agent 侧栏' }, [
            h('div', { class: 'mdai-settings-mount', ref: settings.mount }),
          ])
        }
        const active = state.active
        const running = state.running
        const selection = (state.settings.attachSelection || state.scope === 'selection') && !state.selectionRemoved && active?.selection
        const previewSelection = !!selection && active.selectionSource === 'preview'
        const unmapped = !state.selectionRemoved && active?.previewUnmapped
        const readOnlyScope = active?.readOnly || unmapped || state.editorTools === false
        const unmappedHint = '无法安全定位这段预览文字对应的源码。仍可围绕选区提问。'
        const scope = useScope(state.draft)
        const cursor = scope === 'cursor' && active ? active.position : null
        const target = cursor ? `第 ${cursor.lineNumber} 行，第 ${cursor.column} 列` : scopeLabels[scope]
        const saveState = active?.saveFailed ? 'failed' : active?.saved ? 'saved' : 'pending'
        const saveLabel = { failed: '保存失败', saved: '已保存', pending: '待保存' }[saveState]
        const preview = selection ? selection.slice(0, 160).replace(/\s+/g, ' ').trim() : ''
        const entries = state.conversation?.entries ?? []
        const currentAgent = state.agents?.find(agent => agent.id === state.agentId)?.label ?? 'Codex'
        const switching = state.agentSwitching
        const modelBusy = state.modelBusy
        const manager = skills.renderManager()
        const connection = state.status === '已连接' ? 'online' :
          state.status === '正在连接' ? 'connecting' : /重试|断开/.test(state.status) ? 'offline' : 'idle'
        const toolbar = h('header', { class: 'mdai-toolbar' }, [
          h('span', { class: 'mdai-connection', 'data-state': connection, role: 'status' }, state.status),
          h('div', { class: 'mdai-toolbar-actions' }, [
            skills.renderButton(),
            h('button', { type: 'button', disabled: !active || !!running || switching || modelBusy, onClick: newChat }, '新建对话'),
            h('button', { type: 'button', ref: settings.bindGear, class: 'mdai-settings-button',
              'aria-label': '设置', title: '设置', disabled: !state.settingsReady || !!running || switching || modelBusy,
              onClick: settings.toggle }, '⚙'),
          ]),
        ])
        const chat = manager ? [manager] : [
          h('main', { class: 'mdai-transcript', ref: transcript, role: 'log', 'aria-label': '对话' },
            entries.length ? entries.map(renderEntry) : [
              h('div', { class: 'mdai-empty' }, [
                h('span', { class: 'mdai-empty-mark', 'aria-hidden': 'true' }, '✦'),
                h('strong', active ? '询问这篇笔记' : '打开笔记后使用 Agent'),
                active && !readOnlyScope ? h('span', '选中文字，可限定修改范围。') : null,
                skills.renderPins(),
              ]),
            ]),
          state.settings.showUsage && state.conversation?.usage ? h('div', { class: 'mdai-usage' }, [
            h('span', '上下文用量'),
            h('meter', { min: 0, max: state.conversation.usage.size,
              value: Math.min(state.conversation.usage.used, state.conversation.usage.size), 'aria-label': '上下文用量' }),
            h('span', `${state.conversation.usage.used.toLocaleString()} / ${state.conversation.usage.size.toLocaleString()}`),
          ]) : null,
          running ? h('div', { class: 'mdai-progress', role: 'status' }, [
            h('strong', running.target), h('span', running.progress),
          ]) : null,
          state.error ? h('div', { class: 'mdai-error', role: 'alert' }, state.error) : null,
          h('form', { class: 'mdai-composer', onSubmit: onSend }, [
            active ? h('div', { class: 'mdai-reference' }, [
              h('strong', { class: 'mdai-filename', title: active.path || active.name }, active.name),
              h('span', { class: 'mdai-save', 'data-save': saveState }, saveLabel),
            ]) : h('div', { class: 'mdai-meta' }, '请打开 Markdown 笔记'),
            selection ? h('div', { class: 'mdai-selection' }, [
              h('details', [
                h('summary', [
                  h('span', { class: 'mdai-selection-label', title: unmapped ? unmappedHint : undefined },
                    previewSelection ? '预览选区' : '选区'),
                  h('span', { class: 'mdai-selection-preview' }, preview ? preview + (selection.length > 160 ? '…' : '') : '空白字符'),
                ]),
                h('pre', selection),
              ]),
              h('button', { class: 'mdai-remove-selection', type: 'button', title: '移除选区引用',
                'aria-label': '移除选区引用', onClick: removeSelection }, '×'),
            ]) : null,
            h('div', { class: 'mdai-input-box' }, [
              skills.renderSlash(),
              h('textarea', { ref: input, rows: 2, value: state.draft, 'aria-label': `发送给 ${currentAgent}`,
                ...skills.inputAttributes(),
                placeholder: readOnlyScope ? '询问这篇笔记…' : '询问或修改这篇笔记…',
                onInput: event => {
                  state.draft = event.target.value
                  skills.onInput(state.draft)
                },
                onKeydown: event => {
                  if (event.isComposing || skills.handleKey(event)) return
                  const sendKey = state.settings.enterToSend || event.metaKey || event.ctrlKey
                  if (event.key === 'Enter' && sendKey && !event.shiftKey && !running && !switching && active) onSend(event)
                } }),
              h('div', { class: 'mdai-actions' }, [
                h('div', { class: 'mdai-action-tools' }, [
                  h(SessionPicker),
                  h('div', { class: 'mdai-scope' }, [
                    h('select', { 'aria-label': '编辑范围', title: unmapped ? unmappedHint : state.editorTools === false ? `${currentAgent} 当前仅支持问答` : '编辑范围',
                      disabled: !active || !!running || switching || readOnlyScope,
                      value: readOnlyScope ? 'read' : state.scope, onChange: event => selectScope(event.target.value) },
                      scopes.map(([id, label]) => h('option', { value: id }, label))),
                    unmapped ? h('span', { class: 'mdai-target', title: unmappedHint }, '源码未定位') :
                      active && (cursor || (state.scope === 'auto' && !readOnlyScope)) ?
                      h('span', { class: 'mdai-target', title: target, 'aria-label': target },
                        cursor ? `${cursor.lineNumber}:${cursor.column}` : target) : null,
                  ]),
                ]),
                running ? h('button', { type: 'button', class: 'mdai-stop', onClick: stop }, '停止') :
                  h('button', { type: 'submit', class: 'mdai-send',
                    title: state.settings.enterToSend ? 'Enter 发送，Shift + Enter 换行' : '⌘ / Ctrl + Enter 发送',
                    disabled: !state.settingsReady || state.settingsSaving || !active || switching || modelBusy || !state.draft.trim() }, '发送'),
              ]),
            ]),
          ]),
        ]
        return h('section', { ref: root, class: 'mdai-sidebar', 'aria-label': 'Agent 侧栏' }, [toolbar, ...chat])
      }
    },
  }
}

window.registerPlugin({
  name: panelName,
  register(ctx) {
    const sidebar = ctx.workbench.ContentRightSide
    if (!sidebar?.registerPanel || ctx.args.MODE !== 'normal') return
    const controller = createController(ctx)
    if (window.__newApp3CodexToken) window.__newApp3CloseCodex = controller.close
    const style = document.createElement('style')
    style.textContent = [css, pickerCSS, skillsCSS, settingsCSS, lookCSS].join('\n')
    document.head.append(style)
    sidebar.registerPanel({
      name: panelName, displayName: 'Agent', keepAlive: true, component: createPanel(ctx, controller),
    })
    const open = () => sidebar.show(panelName)
    ctx.statusBar.tapMenus(menus => {
      menus[panelName] = { id: panelName, position: 'right', title: 'Agent', onClick: open }
    })
    ctx.action.registerAction({ name: 'codex-sidebar.show', description: '打开 Agent 侧栏',
      handler: open, forUser: true })
    window.addEventListener('beforeunload', controller.close)
  },
})
