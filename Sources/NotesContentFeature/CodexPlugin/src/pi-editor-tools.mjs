// SPDX-License-Identifier: AGPL-3.0-or-later
// The temporary Pi wrapper follows zotero-mcp/plugin/src/agent/runtime.ts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import process from 'node:process'

const extensionSource = String.raw`
function parameters(schema) {
  switch (schema.type) {
    case 'object': {
      const required = new Set(schema.required ?? [])
      const properties = Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => {
        const parameter = parameters(property)
        return [name, required.has(name) ? parameter : Type.Optional(parameter)]
      }))
      return Type.Object(properties, { additionalProperties: false })
    }
    case 'array':
      return Type.Array(parameters(schema.items), { minItems: schema.minItems, maxItems: schema.maxItems })
    case 'integer':
      return Type.Integer({ description: schema.description })
    case 'string':
      return Type.String({ description: schema.description })
    default:
      throw new Error('Unsupported editor tool schema')
  }
}

export default function (pi) {
  const headers = Object.fromEntries(declaration.headers.map(({ name, value }) => [name, value]))
  for (const tool of editorTools) {
    pi.registerTool({
      name: tool.piName,
      label: tool.name,
      description: tool.description,
      parameters: parameters(tool.inputSchema),
      annotations: tool.annotations,
      async execute(id, args, signal) {
        const response = await fetch(declaration.url, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, signal,
          body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool.name, arguments: args } }),
        })
        if (!response.ok) throw new Error('The editor tool could not be reached.')
        const { result, error } = await response.json()
        if (!result || error) throw new Error(error?.message ?? 'Invalid editor response.')
        if (result.isError) throw new Error(result.content?.[0]?.text ?? 'Editor tool error.')
        return { content: result.content, details: undefined }
      },
    })
  }
}
`

function quote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

export function preparePiEditor(cwd, cli, declaration, tools, env) {
  const extension = join(cwd, 'newapp4-editor-tools.ts')
  const agentSettingsDir = join(cwd, '.pi')
  mkdirSync(agentSettingsDir, { mode: 0o700 })
  writeFileSync(join(agentSettingsDir, 'settings.json'), JSON.stringify({ quietStartup: true, enableSkillCommands: false }), { mode: 0o600 })
  const editorTools = tools.map(tool => ({ ...tool, piName: `mcp__${declaration.name}__${tool.name}` }))
  writeFileSync(extension, [
    `import { Type } from 'typebox'`,
    `const declaration = ${JSON.stringify(declaration)}`,
    `const editorTools = ${JSON.stringify(editorTools)}`,
    extensionSource,
  ].join('\n'), { mode: 0o600 })
  const names = editorTools.map(tool => tool.piName).join(',')
  if (process.platform === 'win32') {
    const wrapper = 'newapp4-pi.cmd'
    // The ACP adapter starts one command and supplies its own RPC arguments. Keep file paths out of the batch source.
    const options = '--no-extensions --extension "%MDAI_PI_EXTENSION%" --tools "%MDAI_PI_TOOLS%" --no-skills --no-prompt-templates --no-context-files --no-session'
    writeFileSync(join(cwd, wrapper), [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'if not defined MDAI_PI_ENTRY goto native',
      `"%MDAI_PI_CLI%" "%MDAI_PI_ENTRY%" ${options} %*`,
      'exit /b %ERRORLEVEL%',
      ':native',
      `"%MDAI_PI_CLI%" ${options} %*`,
      'exit /b %ERRORLEVEL%',
      '',
    ].join('\r\n'), { mode: 0o700 })
    return {
      PATH: [cwd, env.PATH].filter(Boolean).join(delimiter),
      PI_ACP_PI_COMMAND: wrapper,
      MDAI_PI_CLI: cli.command,
      MDAI_PI_ENTRY: cli.args[0] ?? '',
      MDAI_PI_EXTENSION: extension,
      MDAI_PI_TOOLS: names,
    }
  }
  const wrapper = join(cwd, 'newapp4-pi.sh')
  const args = [cli.command, ...cli.args, '--no-extensions', '--extension', extension, '--tools', names,
    '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-session']
  const command = args.map(quote).join(' ')
  writeFileSync(wrapper, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 })
  return { PI_ACP_PI_COMMAND: wrapper }
}
