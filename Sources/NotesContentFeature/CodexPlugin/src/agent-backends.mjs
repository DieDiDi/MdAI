// SPDX-License-Identifier: AGPL-3.0-or-later
// Backend IDs, bridge choices and Claude environment cleanup adapted from
// zotero-mcp/plugin/src/agent/backends.ts and env.ts. See THIRD_PARTY_NOTICES.md.
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { agentOptions } from './agent-options.mjs'

const backends = {
  codex: { cli: 'codex', cliOverride: 'MDAI_CODEX_PATH', bridge: 'codex-acp', bridgeOverride: 'MDAI_ACP_PATH', editorTools: true },
  'claude-code': { cli: 'claude', cliOverride: 'MDAI_CLAUDE_PATH', bridge: 'claude-agent-acp', bridgeOverride: 'MDAI_CLAUDE_ACP_PATH', editorTools: true },
  pi: { cli: 'pi', cliOverride: 'MDAI_PI_PATH', bridge: 'pi-acp', bridgeOverride: 'MDAI_PI_ACP_PATH', editorTools: true },
  opencode: { cli: 'opencode', cliOverride: 'MDAI_OPENCODE_PATH', args: ['acp'], editorTools: false },
}

function findExecutable(command, path) {
  const candidates = isAbsolute(command) ? [command] : path.map(dir => join(dir, command))
  return candidates.find(candidate => {
    try {
      accessSync(candidate, constants.X_OK)
      return statSync(candidate).isFile()
    } catch {
      return false
    }
  })
}

function zoteroBridgeDirs() {
  const profiles = join(homedir(), 'Library/Application Support/Zotero/Profiles')
  try {
    return readdirSync(profiles, { withFileTypes: true })
      .filter(profile => profile.isDirectory())
      .map(profile => profile.name)
      .sort()
      .map(profile => join(profiles, profile, 'zotero-chat/bridges/node_modules/.bin'))
  } catch {
    return []
  }
}

export function resolveBackend(agentId) {
  if (!Object.hasOwn(backends, agentId)) throw new Error('未知 Agent。')
  const spec = backends[agentId]
  const { env } = process
  const path = [
    ...(env.PATH ?? '').split(delimiter).filter(isAbsolute),
    join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
  ]
  const cli = findExecutable(env[spec.cliOverride] || spec.cli, path)
  if (!cli) throw new Error(`找不到 ${spec.cli}。请安装后重试，或设置 ${spec.cliOverride}。`)
  const bridgePath = agentId === 'codex' ? path : [...path, ...zoteroBridgeDirs()]
  const bridge = spec.bridge && findExecutable(env[spec.bridgeOverride] || spec.bridge, bridgePath)
  if (spec.bridge && !bridge) {
    throw new Error(`找不到 ${spec.bridge}。请安装后重试，或设置 ${spec.bridgeOverride}。`)
  }
  const childEnv = { ...env, PATH: path.join(delimiter) }
  delete childEnv.ELECTRON_RUN_AS_NODE
  return { cli, adapter: bridge || cli, args: spec.args ?? [], env: childEnv, editorTools: spec.editorTools }
}

export function detectAgents() {
  return agentOptions.map(option => {
    try {
      const { editorTools } = resolveBackend(option.id)
      return { ...option, available: true, editorTools }
    } catch (error) {
      return { ...option, available: false, reason: error.message }
    }
  })
}

// Markers of a parent Claude Code session that make an ACP bridge refuse to start.
const parentSessionVars = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_PID', 'CLAUDE_EFFORT',
]
const parentSessionPrefixes = ['CLAUDE_CODE_SESSION', 'CLAUDE_CODE_MESSAGING', 'CLAUDE_AGENT_SDK']

export function claudeEnvironment(env, cli) {
  for (const name of parentSessionVars) delete env[name]
  for (const name of Object.keys(env)) {
    if (parentSessionPrefixes.some(prefix => name.startsWith(prefix))) delete env[name]
  }
  return { ...env, CLAUDE_CODE_EXECUTABLE: cli }
}
