// SPDX-License-Identifier: AGPL-3.0-or-later
import { Pickers } from './vendor/picker/pickers.ts'

const options = items => (items ?? []).map(({ id, label, description }) => ({ id, name: label, description }))

export function createSessionPicker(ctx, controller) {
  const { state, selectAgent, checkAgents, loadSessionOptions, selectSessionModel, selectSessionEffort } = controller
  const { h, onBeforeUnmount, onMounted, ref, watch } = ctx.lib.vue
  return {
    name: 'SessionPicker',
    setup() {
      const slot = ref(null)
      let picker

      function choices(catalog = state.sessionOptions) {
        return {
          backend: state.agentId, agents: state.agents ?? [],
          models: options(catalog?.options), model: catalog?.currentModelId ?? undefined,
          defaultModel: catalog?.defaultModelId ?? undefined,
          efforts: options(catalog?.efforts), effort: catalog?.currentEffortId ?? undefined,
          defaultEffort: catalog?.defaultEffortId ?? undefined,
        }
      }

      const busy = () => Boolean(state.modelBusy || state.running || state.agentSwitching)

      function sync() {
        if (!picker) return
        picker.set(choices())
        picker.button.disabled = Boolean(state.running || state.agentSwitching || (state.modelBusy && !picker.isOpen))
      }

      function outside(event) {
        if (picker.isOpen && !picker.inside(event.composedPath())) picker.close()
      }

      onMounted(() => {
        const trigger = slot.value
        const host = trigger.closest('.mdai-actions') ?? trigger
        picker = new Pickers(host, {
          busy,
          async load() {
            const [catalog] = await Promise.all([
              state.active ? loadSessionOptions() : null,
              checkAgents().catch(() => {}),
            ])
            return choices(catalog ?? state.sessionOptions)
          },
          async pick(kind, id) {
            try {
              const result = await (kind === 'model' ? selectSessionModel(id) : selectSessionEffort(id))
              return choices(result ?? state.sessionOptions)
            } catch (error) {
              if (!picker.isOpen) state.error = `无法应用选项：${error.message}`
              throw error
            }
          },
          switchAgent: selectAgent,
          hasMessages: () => Boolean(state.conversation?.entries?.length),
        })
        trigger.append(picker.button)
        sync()
        document.addEventListener('pointerdown', outside, true)
      })

      onBeforeUnmount(() => {
        document.removeEventListener('pointerdown', outside, true)
        picker?.close(false)
      })

      watch(() => [state.agentId, state.agents, state.sessionOptions, state.modelBusy, state.running, state.agentSwitching], sync)
      watch([() => state.active?.uri, () => state.running], () => picker?.close(false))
      watch(() => [state.conversation, state.agentId], ([chat, agent], [oldChat, oldAgent]) => {
        if (chat !== oldChat && agent === oldAgent) picker?.close(false)
      })
      return () => h('span', { ref: slot, class: 'mdai-picker-trigger-shell' })
    },
  }
}
