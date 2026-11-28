// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from zotero-mcp/plugin/src/agent/session.ts. See THIRD_PARTY_NOTICES.md.

function identifier(value) {
  return typeof value === 'string' && value.length ? value : null
}

function readOptions(list, { skipDefault = false } = {}) {
  const options = new Map()
  for (const group of Array.isArray(list) ? list : []) {
    for (const option of Array.isArray(group?.options) ? group.options : [group]) {
      const id = identifier(option?.value) ?? identifier(option?.modelId) ?? identifier(option?.id)
      if (!id || (skipDefault && id === 'default') || options.has(id)) continue
      const description = identifier(option.description)
      options.set(id, { id, label: identifier(option.name) ?? id, ...(description && { description }) })
    }
  }
  return [...options.values()]
}

function readConfig(data) {
  const options = Array.isArray(data?.configOptions) ? data.configOptions : []
  const parse = (option, skipDefault) => {
    if (!identifier(option?.id)) return null
    const choices = readOptions(option.options, { skipDefault })
    const recommended = identifier(option._meta?.jetbrains?.air?.recommendedValue) ?? identifier(option.defaultValue)
    return {
      id: option.id, options: choices, currentId: identifier(option.currentValue),
      defaultId: choices.some(choice => choice.id === recommended) ? recommended : null,
    }
  }
  const model = options.find(option => option?.category === 'model') ??
    options.find(option => option?.id === 'model')
  const effort = options.find(option => option?.category === 'thought_level') ??
    options.find(option => ['thought_level', 'reasoning_effort', 'effort'].includes(option?.id))
  return { model: parse(model, true), effort: parse(effort, false) }
}

const splitLevel = id => /^(.+)\[([^\]]+)\]$/.exec(id ?? '')?.slice(1) ?? null
const baseModelId = id => splitLevel(id)?.[0] ?? id
const hasChoice = (config, id) => config.options.some(option => option.id === id)

function legacyModels(settings) {
  const { options, currentId } = settings
  const models = new Map()
  for (const model of options) {
    const variant = splitLevel(model.id)
    const id = variant ? variant[0] : model.id
    if (!models.has(id)) {
      models.set(id, variant ? { ...model, id, label: model.label.replace(/\s*\([^)]*\)\s*$/, '') } : model)
    }
  }
  return { options: [...models.values()], currentId: baseModelId(currentId) }
}

function legacyEffortOptions(settings, modelId) {
  return settings.options.flatMap(option => {
    const variant = splitLevel(option.id)
    if (!variant || variant[0] !== modelId) return []
    return [{ id: variant[1], label: variant[1] }]
  })
}

function legacyModelChoice(settings, modelId, effortId) {
  const choices = legacyEffortOptions(settings, modelId)
  if (hasChoice(settings, modelId) && !choices.some(choice => choice.id === effortId)) return modelId
  const level = (choices.find(choice => choice.id === effortId) ??
    choices.find(choice => choice.id === 'medium') ?? choices[0])?.id
  return level ? `${modelId}[${level}]` : null
}

function withCurrent(config) {
  const { options, currentId } = config
  return currentId && !hasChoice(config, currentId) ? [{ id: currentId, label: currentId }, ...options] : options
}

function missingMethod(error) {
  return error.rpc?.code === -32601
}

export function createSessionOptions(client, agentId) {
  const sessions = new Map()
  const codex = agentId === 'codex'
  const pi = agentId === 'pi'

  function session(sessionId) {
    const state = sessions.get(sessionId)
    if (!state) throw new Error('找不到此会话的模型设置。')
    return state
  }

  function modelOptions(state) {
    return state.config.model?.options.length ? state.config.model :
      codex ? legacyModels(state.legacyModel) : state.legacyModel
  }

  function effortOptions(state) {
    if (state.config.effort?.options.length) return state.config.effort
    if (!codex) return state.legacyEffort
    const current = splitLevel(state.legacyModel.currentId)
    const modelId = modelOptions(state).currentId
    return {
      options: legacyEffortOptions(state.legacyModel, modelId),
      currentId: current?.[0] === modelId ? current[1] : null,
    }
  }

  function models(sessionId) {
    const state = session(sessionId)
    const model = modelOptions(state)
    const effort = effortOptions(state)
    const defaultModelId = model.defaultId ?? state.defaultModelId
    const defaultEffortId = effort.defaultId
    return {
      options: withCurrent(model), currentModelId: model.currentId,
      ...(defaultModelId && (model.currentId === defaultModelId || hasChoice(model, defaultModelId)) && { defaultModelId }),
      efforts: withCurrent(effort), currentEffortId: effort.currentId,
      ...(defaultEffortId && { defaultEffortId }),
    }
  }

  function update(sessionId, data) {
    const state = sessions.get(sessionId)
    if (!state || !Array.isArray(data?.configOptions)) return
    state.config = readConfig(data)
    const { model, effort } = state.config
    if (model?.currentId) {
      const suffix = effort?.currentId ?? splitLevel(state.legacyModel.currentId)?.[1]
      const wireId = codex ? legacyModelChoice(state.legacyModel, model.currentId, suffix) : model.currentId
      if (wireId) state.legacyModel.currentId = wireId
    }
    if (!codex && effort?.currentId) state.legacyEffort.currentId = effort.currentId
  }

  async function setConfig(sessionId, kind, option, value) {
    const result = await client.request('session/set_config_option', { sessionId, configId: option.id, value })
    if (Array.isArray(result?.configOptions)) update(sessionId, result)
    else if (session(sessionId).config[kind] === option) option.currentId = value
  }

  async function setLegacyModel(sessionId, wireId) {
    const state = session(sessionId)
    const config = state.config
    const result = await client.request('session/set_model', { sessionId, modelId: wireId })
    state.legacyModel.currentId = wireId
    if (Array.isArray(result?.configOptions)) update(sessionId, result)
    else if (state.config === config) {
      if (config.model) config.model.currentId = codex ? baseModelId(wireId) : wireId
      if (codex && config.effort) config.effort.currentId = splitLevel(wireId)?.[1] ?? null
    }
  }

  async function setModel(sessionId, modelId) {
    const state = session(sessionId)
    const model = modelOptions(state)
    if (model.currentId === modelId) return models(sessionId)
    if (!hasChoice(model, modelId)) throw new Error('该模型不在当前会话的可选列表中。')
    const effort = effortOptions(state).currentId
    const legacyId = codex ? legacyModelChoice(state.legacyModel, modelId, effort) : modelId
    if (model.id) {
      try {
        await setConfig(sessionId, 'model', model, modelId)
      } catch (error) {
        if (!missingMethod(error) || !legacyId) throw error
        await setLegacyModel(sessionId, legacyId)
      }
    } else if (legacyId) await setLegacyModel(sessionId, legacyId)
    else throw new Error('当前会话无法切换到该模型。')

    const currentEffort = effortOptions(state)
    if (!codex && effort && currentEffort.currentId !== effort && hasChoice(currentEffort, effort)) {
      // Keep the user's previous level when the newly selected model still supports it.
      await setEffort(sessionId, effort).catch(() => {})
    }
    return models(sessionId)
  }

  async function setEffort(sessionId, effortId) {
    const state = session(sessionId)
    const effort = effortOptions(state)
    if (effort.currentId === effortId) return models(sessionId)
    if (!hasChoice(effort, effortId)) throw new Error('该推理强度不适用于当前模型。')
    if (effort.id) {
      try {
        await setConfig(sessionId, 'effort', effort, effortId)
        return models(sessionId)
      } catch (error) {
        if (!missingMethod(error)) throw error
        if (!codex && (!pi || !hasChoice(state.legacyEffort, effortId))) throw error
      }
    }
    if (codex) {
      const modelId = modelOptions(state).currentId
      const wireId = `${modelId}[${effortId}]`
      if (!hasChoice(state.legacyModel, wireId)) throw new Error('当前会话无法切换到该推理强度。')
      await setLegacyModel(sessionId, wireId)
    } else if (pi) {
      // Older pi bridges named their thinking levels modes. No permission mode is changed here.
      const config = state.config
      const result = await client.request('session/set_mode', { sessionId, modeId: effortId })
      if (Array.isArray(result?.configOptions)) update(sessionId, result)
      else if (state.config === config) {
        state.legacyEffort.currentId = effortId
        if (config.effort) config.effort.currentId = effortId
      }
    }
    return models(sessionId)
  }

  return {
    add(data) {
      const state = {
        config: readConfig(data),
        legacyModel: {
          options: readOptions(data.models?.availableModels, { skipDefault: true }),
          currentId: identifier(data.models?.currentModelId),
        },
        legacyEffort: {
          options: pi ? readOptions(data.modes?.availableModes) : [],
          currentId: pi ? identifier(data.modes?.currentModeId) : null,
        },
      }
      state.defaultModelId = modelOptions(state).currentId
      sessions.set(data.sessionId, state)
    },
    update,
    models,
    setModel,
    setEffort,
  }
}
