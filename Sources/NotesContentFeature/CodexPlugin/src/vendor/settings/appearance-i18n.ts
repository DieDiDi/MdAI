// SPDX-License-Identifier: AGPL-3.0-or-later
// Appearance strings from Zotero Agent plugin/src/locales/zh-Hans.ts.

import { t as shared } from "../skills/i18n.ts";

const messages = {
  "common.remove": "移除",
  "accent.mono": "单色",
  "accent.red": "红色",
  "accent.orange": "橙色",
  "accent.green": "绿色",
  "accent.teal": "青色",
  "accent.blue": "蓝色",
  "accent.violet": "紫色",
  "bg.glow": "微光",
  "bg.mist": "薄雾",
  "bg.dawn": "晨曦",
  "bg.sage": "灰绿",
  "bg.dusk": "暮色",
  "bg.sand": "沙色",
  "bg.plain": "纯色",
  "look.custom": "自定义颜色",
  "look.hex": "强调色（十六进制）",
  "look.hexBad": "颜色格式为 # 加六位十六进制数字，例如 #2563c9。",
  "look.yourPicture": "您的图片（{name}）",
  "look.title": "外观",
  "look.desc": "面板的外观。更改会立即生效。",
  "look.glass": "毛玻璃",
  "look.glassHint": "半透明的磨砂卡片和菜单。",
  "look.accent": "强调色",
  "look.accentHint": "用于发送按钮、选中内容和工作指示点。单色即黑白。",
  "look.hexLabel": "十六进制",
  "look.background": "背景",
  "look.opening": "正在打开…",
  "look.chooseImage": "选择图片…",
  "look.removeImage": "移除背景图片",
  "look.backgroundHint": "显示在对话后面。图片会缩小后保存在 MdAI 的本地设置目录。",
  "look.visibility": "图片可见度",
  "look.visibilityHint": "调低可让图片融入面板，文字更易阅读。",
  "look.blur": "图片模糊",
  "look.textSize": "文字大小",
  "look.small": "小",
  "look.large": "大",
  "look.density": "密度",
  "look.compact": "紧凑",
  "look.comfortable": "舒适",
} as const;

export type AppearanceKey = keyof typeof messages;

export function t(key: AppearanceKey | "common.default", args: Record<string, string> = {}): string {
  if (key === "common.default") return shared(key);
  return messages[key].replace(/\{(\w+)\}/g, (token, name: string) => args[name] ?? token);
}
