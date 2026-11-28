// SPDX-License-Identifier: AGPL-3.0-or-later
// The temporary Pi wrapper follows zotero-mcp/plugin/src/agent/runtime.ts.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

export function preparePiEditor(cwd, cli, declaration, tools) {
  const extension = join(cwd, 'newapp4-editor-tools.ts')
  const wrapper = join(cwd, 'newapp4-pi.sh')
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
  const args = [cli, '--no-extensions', '--extension', extension, '--tools', names,
    '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-session']
  const command = args.map(quote).join(' ')
  writeFileSync(wrapper, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 })
  return wrapper
}
