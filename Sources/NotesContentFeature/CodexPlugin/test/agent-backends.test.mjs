import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { resolveBackend, windowsCommandCandidates, windowsEnv, windowsShimTarget } from '../src/agent-backends.mjs'

test('Windows command search preserves PATH order, PATHEXT and quoted override paths', () => {
  const directories = ['C:\\Program Files\\nodejs', 'D:\\工具']
  assert.equal(windowsEnv({ Path: 'example' }, 'PATH'), 'example')
  assert.deepEqual(windowsCommandCandidates('codex', directories, '.CMD;.EXE;.JS'), [
    'C:\\Program Files\\nodejs\\codex.cmd', 'C:\\Program Files\\nodejs\\codex.exe',
    'D:\\工具\\codex.cmd', 'D:\\工具\\codex.exe',
  ])
  assert.deepEqual(windowsCommandCandidates('"D:\\工具\\codex-acp.cmd"', directories, '.EXE'), ['D:\\工具\\codex-acp.cmd'])
  assert.deepEqual(windowsCommandCandidates('subfolder\\codex', directories, '.EXE'), [])
})

test('extracts npm and pnpm launcher targets without running a shell', () => {
  const path = 'node_modules\\@agentclientprotocol\\codex-acp\\dist\\index.js'
  const original = `SET dp0=%~dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n)\r\n"%_prog%" "%dp0%\\${path}" %*\r\n`
  const pnpm = `@IF EXIST "%~dp0\\node.exe" (\r\n)\r\n"%_prog%" "%~dp0\\${path}" %*\r\n`
  assert.equal(windowsShimTarget(original), path)
  assert.equal(windowsShimTarget(pnpm), path)
  assert.equal(windowsShimTarget('@echo off\r\nnode %*\r\n'), null)
})

test('finds and resolves an npm-installed Codex and ACP bridge on Windows', { skip: process.platform !== 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mdai-bridges-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cli = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  const bridge = join(directory, 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js')
  await mkdir(dirname(cli), { recursive: true })
  await mkdir(dirname(bridge), { recursive: true })
  await writeFile(cli, '')
  await writeFile(bridge, '')
  const shim = target => `@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\${target}" %*\r\n`
  const cliShim = join(directory, 'codex.cmd')
  const bridgeShim = join(directory, 'codex-acp.cmd')
  await writeFile(cliShim, shim('node_modules\\@openai\\codex\\bin\\codex.js'))
  await writeFile(bridgeShim, shim('node_modules\\@agentclientprotocol\\codex-acp\\dist\\index.js'))
  const overrides = { MDAI_CODEX_PATH: cliShim, MDAI_ACP_PATH: bridgeShim, PATH: dirname(process.execPath) }
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]))
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  Object.assign(process.env, overrides)
  const backend = resolveBackend('codex')
  assert.deepEqual(backend.cli.args, [cli])
  assert.deepEqual(backend.args, [bridge])
  assert.equal(backend.adapter.toLowerCase(), process.execPath.toLowerCase())
})
