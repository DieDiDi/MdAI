// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from Zotero Agent plugin/src/ui/settings.ts and its settings frame.

import { agentOptions } from './agent-options.mjs'
import { env, errMessage, h, icon, isMac } from './vendor/skills/dom.ts'
import { confirmAction, hint, radios, section, seg, selectField, sub, switchRow } from './vendor/skills/settings-parts.ts'
import { t } from './vendor/settings/i18n.ts'

const editScopes = [
  { id: 'auto', label: '自动', help: '有选区时编辑选区，也可按请求插入光标处或修改整篇。' },
  { id: 'read', label: '仅问答', help: '读取当前笔记并在侧栏回答。' },
  { id: 'selection', label: '选区', help: '在当前选中的内容内提交修改。' },
  { id: 'cursor', label: '光标处', help: '在当前光标位置插入内容。' },
  { id: 'document', label: '整篇笔记', help: '在当前这篇笔记的任意位置提交修改。' },
]

const ownProviders = id => id === 'pi' || id === 'opencode'

function frame(title, back, body) {
  return h('main.vw.mdai-settings-page.mdai-skills-surface', { 'aria-label': title },
    h('div.vw__head', null,
      h('button.iconbtn', { type: 'button', 'aria-label': t('frame.back'), title: t('frame.backTip'), onclick: back }, icon('back')),
      h('h2.vw__t', null, title)),
    h('div.vw__body', null, body))
}

export function createSettingsView(host, options = {}) {
  const body = h('div.set')
  const el = frame(t('settings.title'), options.back, body)
  el.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && options.back) {
      event.preventDefault()
      options.back()
    }
  })
  const catalogs = new Map()
  const keys = new Map()
  const keyDrafts = new Map()
  const pendingKeys = new Set()
  let timer
  let notice = ''
  let failed = false
  let saving = Promise.resolve()
  let disposed = false

  const agents = () => options.agents?.() ?? agentOptions
  const statuses = () => options.statuses?.() ?? null
  const label = id => agents().find(agent => agent.id === id)?.label ?? id

  function flash(text = t('settings.saved'), error = false) {
    if (disposed) return
    notice = text
    failed = error
    const status = body.querySelector('.set__saved span')
    if (status) {
      status.textContent = text
      status.classList.toggle('set__error', error)
    }
    env.win.clearTimeout(timer)
    timer = env.win.setTimeout(() => {
      notice = ''
      failed = false
      const current = body.querySelector('.set__saved span')
      if (current) current.textContent = ''
    }, error ? 4800 : 1600)
  }

  function save(change) {
    const operation = saving.then(async () => {
      const patch = typeof change === 'function' ? change(host.getSettings()) : change
      await host.setSettings(patch)
      if (patch.auth) {
        for (const backend of Object.keys(patch.auth)) catalogs.delete(backend)
        void refreshStatuses()
      }
      options.changed?.()
    })
    saving = operation.catch(() => {})
    return operation.then(() => {
      render()
      flash()
    }, error => {
      render()
      flash(t('settings.saveFailed', { error: errMessage(error) }), true)
    })
  }

  const setPerBackend = (key, backend, id) => save(settings => ({ [key]: { ...settings[key], [backend]: id } }))

  async function refreshStatuses() {
    try { await options.refreshStatuses?.() } catch { /* Agent availability will be shown when known. */ }
    render()
  }

  function loadCatalog(backend, force = false) {
    if (!force && catalogs.has(backend)) return
    const request = { state: 'loading' }
    catalogs.set(backend, request)
    Promise.resolve().then(async () => {
      const cached = force ? null : await Promise.resolve(host.runtime.cached?.(backend)).catch(() => null)
      if (cached) return cached
      const catalog = await host.runtime.catalog(backend)
      return { ...catalog, defaultEffortId: catalog.defaultEffortId ?? catalog.currentEffortId }
    }).then(catalog => {
      if (catalogs.get(backend) === request) catalogs.set(backend, { state: 'ok', catalog })
    }, error => {
      if (catalogs.get(backend) === request) catalogs.set(backend, { state: 'error', error: errMessage(error) })
    }).finally(render)
  }

  function choices(settings, catalog, backend) {
    if (!catalog) return []
    const model = catalog.options ?? catalog.models ?? []
    const effort = catalog.efforts ?? []
    function pick(key, title, values, defaultId) {
      const chosen = settings[key]?.[backend] ?? ''
      const defaultChoice = values.find(item => item.id === defaultId)
      const rest = values.filter(item => item !== defaultChoice || item.id === chosen)
        .map(item => ({ id: item.id, label: item.label ?? item.name ?? item.id }))
      if (chosen && !values.some(item => item.id === chosen)) rest.unshift({ id: chosen, label: chosen + '（当前不可用）' })
      const name = defaultChoice?.label ?? defaultChoice?.name
      return selectField(title,
        [{ id: '', label: name ? t('settings.defaultNamed', { name }) : t('common.default') }, ...rest],
        chosen, id => void setPerBackend(key, backend, id))
    }
    return [
      model.length ? pick('model', t('settings.model'), model, catalog.defaultModelId ?? catalog.model) : null,
      effort.length ? pick('effort', t('settings.effort'), effort, catalog.defaultEffortId ?? catalog.effort) : null,
    ]
  }

  function signIn(settings, backend, status) {
    if (ownProviders(backend)) {
      return sub(t('settings.signIn'), hint(t(backend === 'pi' ? 'settings.signIn.pi' : 'settings.signIn.opencode')))
    }
    const mode = settings.auth?.[backend] ?? 'subscription'
    const name = label(backend)
    const mac = isMac()
    const id = `api-key:${backend}`
    const input = h('input.input', {
      type: 'password', autocomplete: 'off', spellcheck: 'false',
      placeholder: t(keys.get(backend) ? 'settings.key.replace' : 'settings.key.paste'),
      'aria-label': t('settings.key.label', { agent: name }), dataset: { fid: id }, value: keyDrafts.get(backend) ?? '',
      oninput: () => keyDrafts.set(backend, input.value),
    })
    async function changeKey(value) {
      if (pendingKeys.has(backend) || value === '') return
      pendingKeys.add(backend)
      if (value) keyDrafts.set(backend, value)
      render()
      try {
        await host.setApiKey(backend, value)
        keys.set(backend, value !== null)
        keyDrafts.delete(backend)
        catalogs.delete(backend)
        options.changed?.()
        flash(t(value === null ? 'settings.key.removed' : mac ? 'settings.key.saved' : 'settings.key.savedEncrypted'))
        void refreshStatuses()
      } catch (error) {
        flash(t('settings.key.saveFailed', { error: errMessage(error) }), true)
      } finally {
        pendingKeys.delete(backend)
        render()
      }
    }
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        void changeKey(input.value.trim())
      }
    })
    return sub(t('settings.signIn'),
      seg(t('settings.signInWith'), [
        { id: 'subscription', label: t('settings.subscription') },
        { id: 'api-key', label: t('settings.apiKey') },
      ], mode, id => void setPerBackend('auth', backend, id)),
      mode === 'subscription'
        ? [hint(status?.account ? t('settings.signedInAs', { account: status.account }) : t('settings.usesAccount')),
          hint(t('settings.subscriptionHint'))]
        : h('div.keyrow', null,
          h('div.keyrow__f', null, input,
            h('button.btn.btn--sm.btn--solid', { type: 'button', disabled: pendingKeys.has(backend), onclick: () => void changeKey(input.value.trim()) }, t('common.save'))),
          keys.get(backend) ? h('div.keyrow__s', null,
            h('span.keyrow__ok', null, icon('check'), t(mac ? 'settings.key.inKeychain' : 'settings.key.encrypted')),
            h('button.lnk', { type: 'button', disabled: pendingKeys.has(backend), onclick: () => void changeKey(null) }, t('common.remove'))) : null,
          hint(mac ? '密钥保存在 macOS 系统钥匙串。' : '密钥由 Windows 系统加密后保存在本机。')))
  }

  function agent(settings) {
    const backend = settings.backend
    const name = label(backend)
    const availability = statuses()
    const status = availability?.find(item => item.id === backend)
    const catalog = catalogs.get(backend)
    let parts
    if (!catalog) {
      parts = h('div.field', null, hint(`从 ${name} 的本机会话读取模型和推理强度。`),
        h('div', null, h('button.btn.btn--sm', { type: 'button', disabled: status?.available === false,
          onclick: () => { loadCatalog(backend, true); render() } }, t('settings.agent.show', { agent: name }))))
    } else if (catalog.state === 'loading') {
      parts = h('div.sk-group', { 'aria-busy': 'true', 'aria-label': t('settings.agent.reading', { agent: name }) },
        h('div.sk.sk--field'), h('div.sk.sk--field'))
    } else if (catalog.state === 'error') {
      parts = h('div.inlineerr', { role: 'alert' }, icon('warn'),
        h('div.inlineerr__tx', null, h('div.inlineerr__t', null, t('settings.agent.readFailed', { agent: name })),
          h('div.inlineerr__d', null, catalog.error)),
        h('button.btn.btn--sm', { type: 'button', onclick: () => { loadCatalog(backend, true); render() } }, t('common.tryAgain')))
    } else {
      parts = choices(settings, catalog.catalog, backend)
    }
    const permission = status?.editorTools === false || agents().find(item => item.id === backend)?.editorTools === false
      ? hint('此智能体在笔记侧栏里提供只读问答。')
      : h('div.field', null, h('span.field__l', null, '笔记权限'),
        radios('新对话的笔记编辑范围', editScopes, settings.mode?.[backend] || 'auto',
          id => void setPerBackend('mode', backend, id)))
    const ready = status?.available === true
      ? t('settings.agent.ready', { agent: name })
      : status?.available === false
        ? t('settings.agent.notReady', { agent: name, reason: status.reason || '未找到本地命令' })
        : t('settings.agent.looking')
    return section(t('common.agent'), t('settings.agent.desc'),
      seg(t('common.agent'), agents().map(item => ({
        id: item.id, label: item.label, title: availability?.find(status => status.id === item.id)?.reason,
      })), backend, id => { if (id !== backend) void save({ backend: id }) }),
      status?.available === false
        ? h('div', null, hint(ready), options.refreshStatuses
          ? h('button.lnk', { type: 'button', onclick: () => void refreshStatuses() }, '重新检查')
          : null)
        : hint(ready),
      signIn(settings, backend, status),
      h('div.fields', null, parts, permission),
      hint('默认模型、推理强度和笔记权限用于新对话。输入框旁的菜单可以更改当前对话。'))
  }

  const flag = (settings, key, title, help) => switchRow(title, help, Boolean(settings[key]), on => void save({ [key]: on }))

  function data() {
    return section(t('settings.data'), '管理侧栏对话记录和偏好设置。',
      h('div.datarow', null,
        confirmAction({ label: t('settings.data.clear'), ask: '清除侧栏里的全部对话记录？', yes: t('settings.data.clearYes'), danger: true,
          run: async () => { await host.clearHistory(); options.changed?.(); return t('settings.data.cleared') } }),
        confirmAction({ label: t('settings.data.reset'), ask: '恢复侧栏设置的默认值？', yes: t('settings.data.resetYes'), danger: true,
          run: async () => {
            await host.resetSettings()
            catalogs.clear()
            options.changed?.()
            render()
            flash(t('settings.data.wasReset'))
            return t('settings.data.wasReset')
          } })),
      hint('API 密钥、技能和提示词会保留。'))
  }

  function about(settings) {
    const mac = isMac()
    const keys = [
      [t('keys.pinned'), mac ? '⌘⌃ 1–4' : 'Ctrl+Alt+1–4'],
      [t('keys.slash'), '/'],
      [t('keys.send'), settings.enterToSend ? 'Enter' : mac ? '⌘Enter' : 'Ctrl+Enter'],
      [t('keys.newline'), settings.enterToSend ? 'Shift+Enter' : 'Enter'],
    ]
    return section(t('settings.about'), '版本与侧栏快捷键。',
      h('p.about', null, options.version ? `MdAI ${options.version}` : 'MdAI'),
      sub(t('settings.shortcuts'), h('dl.keys', null,
        keys.flatMap(([description, key]) => [h('dt', null, description), h('dd', null, h('kbd', null, key))]))))
  }

  function render() {
    if (disposed) return
    const settings = host.getSettings()
    if (options.catalogReady?.(settings.backend)) loadCatalog(settings.backend)
    // Keep the focused control and scroll anchor when late catalog results repaint the page.
    const focused = body.getRootNode().activeElement
    const fid = body.contains(focused) ? focused.dataset?.fid : undefined
    const selection = fid && typeof focused.selectionStart === 'number'
      ? [focused.selectionStart, focused.selectionEnd] : null
    const scroller = body.parentElement
    const edge = scroller?.getBoundingClientRect().top ?? 0
    const at = scroller ? [...body.children].findIndex(card => card.getBoundingClientRect().bottom > edge + 1) : -1
    const offset = at >= 0 ? body.children[at].getBoundingClientRect().top - edge : 0
    const top = scroller?.scrollTop ?? 0
    body.replaceChildren(
      agent(settings),
      options.appearanceCard?.(render) ?? h('span', { hidden: true }),
      section(t('settings.context'), t('settings.context.desc'),
        flag(settings, 'attachSelection', t('settings.context.selection'), '自动附带当前笔记或预览中选中的文本。')),
      section(t('settings.chat'), t('settings.chat.desc'),
        flag(settings, 'enterToSend', t('settings.chat.enter'), t(settings.enterToSend ? 'settings.chat.enterOn' : 'settings.chat.enterOff')),
        flag(settings, 'scrollOnSend', t('settings.chat.scroll'), '发送后滚动到最新消息。'),
        flag(settings, 'showThinking', t('settings.chat.thinking'), '展开查看智能体随回答提供的思考内容。'),
        flag(settings, 'expandTools', t('settings.chat.tools'), '自动展开笔记编辑记录。'),
        flag(settings, 'showUsage', '显示上下文用量', '在对话下方显示已用 Token 数和上下文容量。')),
      options.skillsCard?.(render) ?? h('span', { hidden: true }),
      data(), about(settings),
      h('div.set__saved', { role: 'status', 'aria-live': 'polite' }, h(failed ? 'span.set__error' : 'span', null, notice)))
    if (scroller) {
      scroller.scrollTop = top
      const current = at >= 0 ? body.children[at] : null
      if (current) scroller.scrollTop += current.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset
    }
    if (fid) {
      const next = [...body.querySelectorAll('[data-fid]')].find(control => control.dataset.fid === fid)
      next?.focus({ preventScroll: true })
      if (selection) next?.setSelectionRange?.(...selection)
    }
  }

  render()
  void refreshStatuses()
  void Promise.all(agents().filter(agent => !ownProviders(agent.id)).map(async agent => {
    try { keys.set(agent.id, await host.hasApiKey(agent.id)) } catch { keys.set(agent.id, false) }
  })).then(render)

  return { el, render, saveError(error) { flash(t('settings.saveFailed', { error: errMessage(error) }), true) }, dispose() {
    disposed = true
    keyDrafts.clear()
    env.win.clearTimeout(timer)
  } }
}
