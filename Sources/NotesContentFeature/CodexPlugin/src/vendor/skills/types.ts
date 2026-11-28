// SPDX-License-Identifier: AGPL-3.0-or-later
// Skills-related types adapted from Zotero Agent plugin/src/types.ts.

export interface PromptEntry {
  id: string;
  title: string;
  text: string;
  slot?: number;
  off?: boolean;
}

export interface SkillEntry {
  name: string;
  description: string;
}

export interface SkillAsset { path: string; text: string }

export interface SkillImport {
  source: string;
  text: string;
  name: string;
  description: string;
  assets?: SkillAsset[];
  skipped?: { path: string; reason: string }[];
}

export interface PanelSettings {
  prompts: PromptEntry[];
  skills: Record<string, { slot?: number; off?: boolean }>;
}

export interface SettingsHost {
  getSettings(): PanelSettings;
  skills: {
    list(): Promise<SkillEntry[]>;
    read(name: string): Promise<string>;
    write(name: string, text: string): Promise<void>;
    remove(name: string): Promise<void>;
    pick(folder: boolean): Promise<SkillImport | null>;
    add(plan: SkillImport, options: { name: string; description: string }): Promise<void>;
  };
}
