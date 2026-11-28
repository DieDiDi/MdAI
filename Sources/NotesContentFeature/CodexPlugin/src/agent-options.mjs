// SPDX-License-Identifier: AGPL-3.0-or-later
// Agent IDs and labels adapted from zotero-mcp/plugin/src/agent/backends.ts.
export const agentOptions = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'pi', label: 'pi' },
  { id: 'opencode', label: 'OpenCode', editorTools: false },
]

export function findAgentOption(id) {
  return agentOptions.find(option => option.id === id)
}
