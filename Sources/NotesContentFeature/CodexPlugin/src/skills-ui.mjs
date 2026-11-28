// SPDX-License-Identifier: AGPL-3.0-or-later
// Mounts Zotero Agent's skills settings card and slash menu in NewApp's Vue sidebar.

import { requestSidePanel } from './browser-runtime.mjs'
import { isMac, slotLabel } from './vendor/skills/dom.ts'
import { t } from './vendor/skills/i18n.ts'
import { skillsCard } from './vendor/skills/settings-skills.ts'
import { enabledSkills, parseInvocation, pinned, planImport, proposeSkill, skillLabel } from './vendor/skills/skills-model.ts'
import { SlashMenu } from './vendor/skills/slash.ts'

async function readUtf8(file) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  if (text.includes('\0')) throw new Error('请选择 UTF-8 编码的 Markdown 或文本文件。')
  return text
}

async function inspectFolder(files) {
  if (files.length > 512) throw new Error('技能文件夹项目过多，请选择一个较小的文件夹。')
  const firstPath = files[0].webkitRelativePath
  const folder = firstPath.split('/')[0]
  const prefix = folder + '/'
  if (!folder || !files.every(file => file.webkitRelativePath.startsWith(prefix))) {
    throw new Error('无法读取文件夹里的相对路径。')
  }
  const items = files.map(file => ({ file, path: file.webkitRelativePath.slice(prefix.length) }))
  const root = items.filter(({ path }) => /^SKILL\.md$/i.test(path))
  if (root.length !== 1 || root[0].file.size > 256 * 1024) {
    throw new Error('所选文件夹的根目录需要有一份 256 KB 以内的 SKILL.md。')
  }

  const text = await readUtf8(root[0].file)
  const plan = planImport(items.map(({ file, path }) => ({
    path, size: file.size, kind: 'file', exec: false, shebang: false,
  })))
  const byPath = new Map(items.map(({ file, path }) => [path, file]))
  const assets = []
  for (const path of plan.copy) {
    try {
      const content = await readUtf8(byPath.get(path))
      if (content.startsWith('#!')) plan.skip.push({ path, reason: t('skills.skip.script') })
      else assets.push({ path, text: content })
    } catch {
      plan.skip.push({ path, reason: t('skills.skip.notPlain') })
    }
  }
  return { source: 'SKILL.md', text, ...proposeSkill(text, folder), assets, skipped: plan.skip }
}

function pickMarkdown(folder = false) {
  return new Promise((resolve, reject) => {
    const picker = document.createElement('input')
    picker.type = 'file'
    if (folder) {
      picker.setAttribute('webkitdirectory', '')
      picker.multiple = true
    } else picker.accept = '.md,.markdown,.txt'
    picker.hidden = true
    document.body.append(picker)
    picker.addEventListener('cancel', () => {
      picker.remove()
      resolve(null)
    }, { once: true })
    picker.addEventListener('change', async () => {
      const files = Array.from(picker.files)
      picker.remove()
      if (!files.length) return resolve(null)
      try {
        if (folder) return resolve(await inspectFolder(files))
        const [file] = files
        if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 256 * 1024) {
          throw new Error('请选择 256 KB 以内的 Markdown 或纯文本文件。')
        }
        const text = await readUtf8(file)
        resolve({ source: file.name, text, ...proposeSkill(text, file.name) })
      } catch (error) {
        reject(error)
      }
    }, { once: true })
    picker.click()
  })
}

const draftSkill = [
  '请和我一起起草一个 MdAI 笔记技能。先问我任务、输入范围、期望输出和几个必要的规则，再按回答撰写，已知的信息无需重复询问。',
  '在聊天中返回完整的 SKILL.md。使用包含 name 和 description 的 YAML frontmatter，名称用小写英文字母、数字和单个连字符，正文写明步骤和检查项。',
  '技能只使用笔记侧栏已经提供的编辑器工具。请在回复中给出 Markdown 草稿，之后我会用「粘贴 Markdown」保存。',
].join('\n')

export function createSkillsView(ctx, { state, run, input }) {
  const { h, ref, onMounted, onBeforeUnmount, nextTick } = ctx.lib.vue
  const managerOpen = ref(false)
  const library = ref({ settings: { skills: {}, prompts: [] }, entries: [] })
  const selectedItem = ref(null)
  const expanded = ref(false)
  const toolbarButton = ref(null)
  const managerError = ref('')
  let managerHost
  let slash
  let slashHost
  let card
  let refreshing
  let saving = Promise.resolve()
  let settingsRevision = 0
  let disposed = false

  function refresh() {
    if (!refreshing) {
      const revision = settingsRevision
      refreshing = requestSidePanel('skillsList').then((snapshot) => {
        library.value = {
          entries: snapshot.entries,
          settings: revision === settingsRevision ? snapshot.settings : library.value.settings,
        }
        return library.value
      }).finally(() => { refreshing = undefined })
    }
    return refreshing
  }

  function save(update) {
    const commit = saving.then(async () => {
      managerError.value = ''
      const patch = update(library.value.settings)
      if (!patch) return false
      try {
        const settings = await requestSidePanel('skillsSettings', { patch })
        ++settingsRevision
        library.value = { ...library.value, settings }
        return true
      } catch (error) {
        managerError.value = error.message
        return false
      } finally {
        paintManager()
      }
    })
    saving = commit.catch(() => {})
    return commit
  }

  function paintManager() {
    if (!managerHost || !card || disposed) return
    const active = document.activeElement
    const fid = managerHost.contains(active) ? active.dataset?.fid : null
    const selection = [active?.selectionStart, active?.selectionEnd]
    managerHost.replaceChildren(card())
    const next = fid && Array.from(managerHost.querySelectorAll('[data-fid]')).find(element => element.dataset.fid === fid)
    if (next) {
      next.focus({ preventScroll: true })
      if (typeof selection[0] === 'number') next.setSelectionRange?.(...selection)
    }
  }

  function createSettingsCard(render, close) {
    return skillsCard({
      getSettings: () => library.value.settings,
      skills: {
        list: async () => (await refresh()).entries,
        read: name => requestSidePanel('skillsRead', { name }),
        write: (name, text) => requestSidePanel('skillsSave', { mode: 'edit', name, text }),
        remove: (name) => {
          const pending = saving.then(async () => {
            const settings = await requestSidePanel('skillsRemove', { name })
            ++settingsRevision
            library.value = { ...library.value, settings }
          })
          saving = pending.catch(() => {})
          return pending
        },
        pick: pickMarkdown,
        add: ({ text, assets }, { name, description }) =>
          requestSidePanel('skillsSave', { mode: 'create', name, description, text, assets }),
      },
    }, {
      save: async update => {
        const result = await save(update)
        if (render !== paintManager) render()
        return result
      },
      rerender: render,
      createSkill: canRun() ? () => {
        close()
        createSkill()
      } : undefined,
    })
  }

  function showManager(visible) {
    if (managerOpen.value === visible) return
    closeSlash()
    managerError.value = ''
    managerOpen.value = visible
    if (visible) card = createSettingsCard(paintManager, () => showManager(false))
    else {
      card = null
      nextTick(() => toolbarButton.value?.focus())
    }
  }

  function canRun() {
    return !!state.active && !state.running && !state.agentSwitching && !state.modelBusy
  }

  function createSkill(idea = '') {
    if (!canRun()) return
    const instruction = idea ? draftSkill + '\n\n我的技能想法：' + idea : draftSkill
    void run(null, instruction)
  }

  function runPin(slot) {
    if (!canRun()) return false
    const pin = pinnedItems().find(entry => entry.slot === slot)
    if (!pin) return false
    if (pin.kind === 'skill') void run(pin.name, '')
    else if (pin.prompt.text.trim()) void run(null, pin.prompt.text)
    return true
  }

  function pinnedItems() {
    const names = new Set(library.value.entries.map(entry => entry.name))
    return pinned(library.value.settings).filter(item => item.kind === 'skill' ? names.has(item.name) : item.prompt.text.trim())
  }

  function shortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat || managerOpen.value ||
        !toolbarButton.value?.getClientRects().length) return
    const enabled = isMac()
      ? event.metaKey && event.ctrlKey && !event.altKey
      : event.ctrlKey && event.altKey && !event.metaKey
    if (enabled && !event.shiftKey && /^[1-4]$/.test(event.key) && runPin(Number(event.key))) event.preventDefault()
  }

  function mountManager(node) {
    if (managerHost === node) return
    managerHost = node
    if (node) paintManager()
  }

  async function slashItems() {
    const { settings, entries } = await refresh()
    return [
      ...enabledSkills(settings, entries).map(({ name, description }) => ({
        group: 'Skills', id: name, label: '/' + name, detail: description, insert: '/' + name + ' ',
      })),
      { group: 'Skills', id: 'create-skill', label: '/create-skill', detail: '让 Agent 起草一份 SKILL.md', insert: '/create-skill ' },
      ...settings.prompts.filter(({ off, text }) => !off && text.trim()).map(({ id, title, text }) => ({
        group: 'Prompts', id, label: title || text, detail: title ? text : '', insert: text,
      })),
    ]
  }

  function closeSlash() {
    slash?.close()
    expanded.value = false
  }

  function mountSlash(node) {
    if (slashHost === node) return
    slashHost = node
    closeSlash()
    slash = node ? new SlashMenu(node, slashItems, (item) => {
      closeSlash()
      state.draft = item.insert
      nextTick(() => {
        input.value?.focus()
        input.value?.setSelectionRange(state.draft.length, state.draft.length)
      })
    }) : null
    if (slash) slash.onActive = id => { selectedItem.value = id }
  }

  function outside(event) {
    if (expanded.value && event.target !== input.value && !slash?.el.contains(event.target)) closeSlash()
  }

  onMounted(() => {
    void refresh().catch(() => {})
    window.addEventListener('keydown', shortcut)
    window.addEventListener('pointerdown', outside)
  })
  onBeforeUnmount(() => {
    disposed = true
    closeSlash()
    window.removeEventListener('keydown', shortcut)
    window.removeEventListener('pointerdown', outside)
  })

  return {
    open: managerOpen,
    createSettingsCard,
    renderButton: () => h('button', {
      type: 'button', ref: toolbarButton, 'aria-label': t('skills.title'), 'aria-expanded': managerOpen.value,
      'aria-controls': managerOpen.value ? 'mdai-skills-manager' : undefined,
      onClick: () => showManager(!managerOpen.value),
    }, managerOpen.value ? '关闭技能' : '技能'),
    renderManager: () => managerOpen.value ? h('main', {
      class: 'mdai-skills-manager mdai-skills-surface', id: 'mdai-skills-manager', 'aria-label': t('skills.title'),
      onKeydown: (event) => {
        if (event.key === 'Escape') showManager(false)
      },
    }, [
      managerError.value ? h('p', { class: 'mdai-error', role: 'alert' }, managerError.value) : null,
      h('div', { ref: mountManager }),
    ]) : null,
    renderPins: () => {
      const entries = pinnedItems()
      return h('section', { class: 'pins mdai-skills-surface', 'aria-label': t('empty.startWith') }, [
        h('div', { class: 'pins__head' }, [
          h('h3', { class: 'eyebrow' }, t('empty.startWith')),
          h('button', { class: 'lnk', type: 'button', onClick: () => showManager(true) }, t('common.edit')),
        ]),
        entries.length ? h('ul', { class: 'pins__list' }, entries.map((entry) => {
          const key = entry.slot
          const label = entry.kind === 'prompt' ? entry.prompt.title || entry.prompt.text : skillLabel(entry.name)
          return h('li', { key }, h('button', {
            class: 'pin', type: 'button', disabled: !canRun(),
            title: entry.kind === 'skill' ? t('empty.pinSkillTip', { label, name: entry.name }) : entry.prompt.text,
            'aria-keyshortcuts': isMac() ? 'Meta+Control+' + key : 'Control+Alt+' + key,
            onClick: () => runPin(key),
          }, [h('span', { class: 'pin__t' }, label), h('kbd', { class: 'pin__k' }, slotLabel(key))]))
        })) : h('p', { class: 'pins__none' }, t('empty.noPins')),
      ])
    },
    renderSlash: () => h('div', { class: 'mdai-slash-mount mdai-skills-surface', ref: mountSlash }),
    inputAttributes: () => ({
      'aria-autocomplete': 'list',
      'aria-controls': expanded.value ? 'mdai-skills-slash' : undefined,
      'aria-activedescendant': selectedItem.value ?? undefined,
    }),
    onInput(value) {
      const query = /^\/([^\s/]{0,64})$/.exec(value)
      if (query && slash) {
        slash.show(query[1])
        expanded.value = true
      } else closeSlash()
    },
    handleKey(event) {
      if (!slash?.handleKey(event)) return false
      if (!slash.isOpen) expanded.value = false
      event.preventDefault()
      return true
    },
    sendDraft() {
      closeSlash()
      const invocation = parseInvocation(state.draft)
      if (invocation?.name !== 'create-skill') return false
      if (canRun()) {
        state.draft = ''
        createSkill(invocation.rest)
      }
      return true
    },
  }
}
