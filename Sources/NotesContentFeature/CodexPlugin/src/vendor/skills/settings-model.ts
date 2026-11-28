// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Zotero Agent plugin/src/ui/settings-model.ts; see THIRD_PARTY_NOTICES.md.

import type { PromptEntry } from "./types.ts";

/** A long path shortened in the middle ("/Users/me/\u2026/Zotero Chat"), keeping the start and the last folder. */
export function shortPath(p: string, max = 34): string {
  if (p.length <= max) return p;
  const parts = p.split("/");
  const last = parts[parts.length - 1] || parts[parts.length - 2] || p;
  const head = parts.slice(0, 3).join("/");
  const mid = `${head}/\u2026/${last}`;
  if (mid.length <= max) return mid;
  return last.length >= max ? `\u2026${last.slice(-(max - 1))}` : `\u2026/${last}`;
}

// prompts: every edit returns a new list (pins and on/off are in skills-model.ts, shared with the skills)
export const editPrompt = (list: PromptEntry[], i: number, patch: Partial<Pick<PromptEntry, "title" | "text">>): PromptEntry[] => list.map((p, k) => (k === i ? { ...p, ...patch } : p));
export const addPrompt = (list: PromptEntry[], id: string): PromptEntry[] => [...list, { id, title: "", text: "" }];
export const removePrompt = (list: PromptEntry[], i: number): PromptEntry[] => list.filter((_, k) => k !== i);

