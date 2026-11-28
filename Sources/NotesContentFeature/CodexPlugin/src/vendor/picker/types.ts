// SPDX-License-Identifier: AGPL-3.0-or-later
// Picker-related types from Zotero Agent plugin/src/types.ts.

export type BackendId = "codex" | "pi" | "claude-code" | "opencode";
export interface ModelOption { id: string; name: string; description?: string }
export type ModeOption = ModelOption;
