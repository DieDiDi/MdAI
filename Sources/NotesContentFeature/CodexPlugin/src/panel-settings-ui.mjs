import { requestSidePanel } from './browser-runtime.mjs'
import { createSettingsView } from './settings-view.mjs'
import { appearanceImages } from './settings-look-host.mjs'
import { Look, readAppearance } from './vendor/settings/appearance.ts'
import { appearanceCard } from './vendor/settings/settings-look.ts'

export function createPanelSettings(ctx, controller, skills, input, root) {
  const { ref, nextTick, watch, onMounted, onBeforeUnmount } = ctx.lib.vue
  const { state } = controller
  const open = ref(false)
  let page
  let pageHost
  let look
  let gear
  const getSettings = () => state.settings
  const lookHost = { getSettings: () => ({ appearance: readAppearance(getSettings().appearance) }), ...appearanceImages }
  const host = {
    getSettings,
    setSettings: controller.setPanelSettings,
    resetSettings: controller.resetPanelSettings,
    clearHistory: controller.clearHistory,
    hasApiKey: agentId => requestSidePanel('hasAgentApiKey', { agentId }),
    setApiKey: controller.setAgentApiKey,
    runtime: {
      catalog: agentId => requestSidePanel('getAgentCatalog', { agentId }),
      cached: async agentId => controller.cachedSessionOptions(agentId),
    },
  }

  function close(focus = true) {
    page?.dispose()
    page = null
    open.value = false
    if (focus) void nextTick(() => gear?.focus())
  }

  function mount(node) {
    if (node === pageHost) return
    pageHost = node
    if (!node || !open.value || !look) return
    let drawLook
    let drawSkills
    page = createSettingsView(host, {
      back: () => close(),
      agents: () => state.agents,
      statuses: () => state.agents.some(agent => agent.available !== undefined) ? state.agents : null,
      refreshStatuses: controller.checkAgents,
      catalogReady: agentId => Boolean(controller.cachedSessionOptions(agentId)),
      version: '2.0.0',
      appearanceCard(render) {
        drawLook ??= appearanceCard(lookHost, look, async patch => {
          try {
            await controller.setPanelSettings({ appearance: patch })
          } catch (error) {
            page?.saveError(error)
          } finally {
            look.apply()
            render()
          }
        }, render)
        return drawLook()
      },
      skillsCard(render) {
        drawSkills ??= skills.createSettingsCard(render, () => {
          close(false)
          void nextTick(() => input.value?.focus())
        })
        return drawSkills()
      },
    })
    node.replaceChildren(page.el)
    page.render()
    page.el.querySelector('.vw__head button')?.focus()
  }

  onMounted(() => { look = new Look(root.value, lookHost); look.apply() })
  onBeforeUnmount(() => { close(false); look?.dispose() })
  watch(() => state.settings.appearance, () => look?.apply())
  watch(() => state.agents, () => page?.render())

  return {
    open,
    toggle() {
      if (open.value) close()
      else if (!state.running && !state.modelBusy && !state.agentSwitching) open.value = true
    },
    mount,
    bindGear: node => { gear = node },
  }
}
