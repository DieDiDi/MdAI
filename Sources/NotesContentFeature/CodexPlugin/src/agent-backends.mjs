// SPDX-License-Identifier: AGPL-3.0-or-later
// Backend IDs, bridge choices and Claude environment cleanup adapted from
// zotero-mcp/plugin/src/agent/backends.ts and env.ts. See THIRD_PARTY_NOTICES.md.
import { accessSync, constants, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, win32 } from 'node:path'
import process from 'node:process'
import { shimTarget } from '../../../../Plugins/NotesAgent/vendor/zotero-agent/src/agent/windows.ts'
import { agentOptions } from './agent-options.mjs'

const backends = {
  codex: { cli: 'codex', cliOverride: 'MDAI_CODEX_PATH', bridge: 'codex-acp', bridgeOverride: 'MDAI_ACP_PATH', editorTools: true },
  'claude-code': { cli: 'claude', cliOverride: 'MDAI_CLAUDE_PATH', bridge: 'claude-agent-acp', bridgeOverride: 'MDAI_CLAUDE_ACP_PATH', editorTools: true },
  pi: { cli: 'pi', cliOverride: 'MDAI_PI_PATH', bridge: 'pi-acp', bridgeOverride: 'MDAI_PI_ACP_PATH', editorTools: true },
  opencode: { cli: 'opencode', cliOverride: 'MDAI_OPENCODE_PATH', args: ['acp'], editorTools: false },
}

function isExecutable(candidate) {
  try {
    accessSync(candidate, constants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function findExecutable(command, path) {
  const candidates = isAbsolute(command) ? [command] : path.map(dir => join(dir, command))
  return candidates.find(isExecutable)
}

const windows = process.platform === 'win32'
const executableExtension = /\.(exe|com)$/i
const batchExtension = /\.(cmd|bat)$/i
const scriptExtension = /\.(js|cjs|mjs)$/i

export function windowsEnv(env, name) {
  const key = Object.keys(env).find(key => key.toUpperCase() === name.toUpperCase())
  return key && env[key]
}

export function windowsCommandCandidates(command, directories, pathExt) {
  const name = command.replace(/^"(.*)"$/, '$1')
  if (!win32.isAbsolute(name) && /[\\/:]/.test(name)) return []
  const candidates = win32.isAbsolute(name) ? [name] : directories.map(dir => win32.join(dir, name))
  if (executableExtension.test(name) || batchExtension.test(name) || scriptExtension.test(name)) return candidates
  if (win32.extname(name)) return []
  const suffixes = (pathExt || '.COM;.EXE;.BAT;.CMD').split(';')
    .map(suffix => suffix.trim().toLowerCase())
    .filter(suffix => executableExtension.test(suffix) || batchExtension.test(suffix))
  return candidates.flatMap(candidate => suffixes.map(suffix => candidate + suffix))
}

export function windowsShimTarget(contents) {
  return shimTarget(contents.replace(/%~dp0[\\/]/gi, '%dp0%\\'))
}

function windowsLaunch(command, directories, pathExt) {
  for (const candidate of windowsCommandCandidates(command, directories, pathExt)) {
    if (!isExecutable(candidate)) continue
    if (executableExtension.test(candidate)) return { command: candidate, args: [], native: candidate }
    let entry = candidate
    try {
      if (batchExtension.test(candidate)) {
        if (statSync(candidate).size > 64 * 1024) continue
        const target = windowsShimTarget(readFileSync(candidate, 'utf8'))
        if (!target || win32.isAbsolute(target)) continue
        entry = win32.resolve(win32.dirname(candidate), target)
        if (!isExecutable(entry)) continue
        if (executableExtension.test(entry)) return { command: entry, args: [], native: entry }
      }
      if (!scriptExtension.test(entry) && !hasNodeShebang(entry)) continue
      const node = [win32.join(win32.dirname(candidate), 'node.exe'),
        ...directories.map(dir => win32.join(dir, 'node.exe'))].find(isExecutable)
      if (node) return { command: node, args: [entry] }
    } catch { /* Continue searching PATH if a launcher no longer has its target. */ }
  }
}

function hasNodeShebang(filename) {
  if (win32.extname(filename) || statSync(filename).size > 5 * 1024 * 1024) return false
  return /^#![^\r\n]*\bnode(?:\.exe)?(?:\s|$)/i.test(readFileSync(filename, 'utf8').split(/\r?\n/, 1)[0])
}

function bundledWindowsCodex(launch) {
  if (launch.native) return launch.native
  const [entry] = launch.args
  const resolve = createRequire(entry).resolve
  const architectures = process.arch === 'arm64' ? ['arm64', 'x64'] : ['x64', 'arm64']
  for (const arch of architectures) {
    const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    const vendors = [win32.resolve(win32.dirname(entry), '../vendor')]
    try {
      const pkg = resolve(`@openai/codex-win32-${arch}/package.json`)
      vendors.unshift(win32.join(win32.dirname(pkg), 'vendor'))
    } catch { /* Older npm distributions shipped the executable in the CLI package. */ }
    for (const vendor of vendors) {
      const executable = ['bin', 'codex'].map(folder => win32.join(vendor, triple, folder, 'codex.exe')).find(isExecutable)
      if (executable) return executable
    }
  }
}

function zoteroBridgeDirs(env) {
  const appData = windows && windowsEnv(env, 'APPDATA')
  const profiles = windows
    ? appData && join(appData, 'Zotero', 'Zotero', 'Profiles')
    : join(homedir(), 'Library/Application Support/Zotero/Profiles')
  if (!profiles) return []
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
  const appData = windows && windowsEnv(env, 'APPDATA')
  const inherited = windows ? windowsEnv(env, 'PATH') : env.PATH
  const extra = windows
    ? [appData && join(appData, 'npm'), join(homedir(), '.local', 'bin')]
    : [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  const path = [...new Set([...(inherited ?? '').split(delimiter), ...extra]
    .filter(Boolean).map(dir => windows ? dir.trim().replace(/^"(.*)"$/, '$1') : dir).filter(isAbsolute))]
  const search = (command, directories) => {
    if (windows) return windowsLaunch(command, directories, windowsEnv(env, 'PATHEXT'))
    const native = findExecutable(command, directories)
    return native && { command: native, args: [], native }
  }
  const cli = search(env[spec.cliOverride] || spec.cli, path)
  if (!cli) throw new Error(`找不到 ${spec.cli}。请安装后重试，或设置 ${spec.cliOverride}。`)
  const bridgePath = agentId === 'codex' ? path : [...path, ...zoteroBridgeDirs(env)]
  const bridge = spec.bridge && search(env[spec.bridgeOverride] || spec.bridge, bridgePath)
  if (spec.bridge && !bridge) {
    throw new Error(`找不到 ${spec.bridge}。请安装后重试，或设置 ${spec.bridgeOverride}。`)
  }
  const childEnv = { ...env, PATH: path.join(delimiter) }
  if (windows) {
    for (const key of Object.keys(childEnv)) {
      if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete childEnv[key]
    }
  }
  delete childEnv.ELECTRON_RUN_AS_NODE
  const adapter = bridge || cli
  return {
    cli, adapter: adapter.command, args: [...adapter.args, ...(spec.args ?? [])], env: childEnv,
    nativeCli: windows && agentId === 'codex' ? bundledWindowsCodex(cli) : cli.native,
    editorTools: spec.editorTools,
  }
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
  if (cli) env.CLAUDE_CODE_EXECUTABLE = cli
  else delete env.CLAUDE_CODE_EXECUTABLE
  return env
}
