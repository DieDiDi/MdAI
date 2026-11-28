// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Zotero Agent plugin/src/ui/dom.ts; see THIRD_PARTY_NOTICES.md.

const XHTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

export const env: { doc: Document; win: Window & typeof globalThis } = {
  doc: (globalThis as { document?: Document }).document as Document,
  win: (globalThis as { window?: Window }).window as Window & typeof globalThis,
};

export function initEnv(root: ShadowRoot): void {
  env.doc = root.ownerDocument;
  env.win = (root.ownerDocument.defaultView ?? env.win) as Window & typeof globalThis;
}

export type Kid = Node | string | number | null | undefined | false | Kid[];
type Props = Record<string, unknown>;

const isNode = (k: unknown): k is Node => typeof k === "object" && k !== null && "nodeType" in k;

/**
 * h("div.card.card--x", { onclick, dataset, ...attrs }, ...children)
 * No `html` prop on purpose: the panel never parses markup, it builds nodes. Event handlers only
 * as functions (an `onclick="..."` string would be script).
 */
export function h(spec: string, props?: Props | null, ...kids: Kid[]): HTMLElement {
  const [name, ...classes] = spec.split(".");
  const el = env.doc.createElementNS(XHTML, name || "div") as HTMLElement;
  if (classes.length) el.className = classes.join(" ");
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) {
        if (typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
      } else if (k === "dataset") Object.assign(el.dataset, v as Record<string, string>);
      else if (k === "text") el.textContent = String(v);
      else if (k === "value") (el as HTMLInputElement).value = String(v);
      else if (k === "checked") (el as HTMLInputElement).checked = true;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  append(el, kids);
  return el;
}

export function append(el: Node, kids: Kid[]): void {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else if (isNode(k)) el.appendChild(k);
    else el.appendChild(env.doc.createTextNode(String(k)));
  }
}

export function clear(el: Node): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function setKids(el: Node, ...kids: Kid[]): void {
  clear(el);
  append(el, kids);
}

// ───────────────────────────── icons ─────────────────────────────
type Shape = string | [string, Record<string, string>];
const ICONS = {
  chevDown: ["M3.2 6 8 10.8 12.8 6"],
  search: [["circle", { cx: "7.1", cy: "7.1", r: "4.5" }], "M10.4 10.4 13.6 13.6"],
  close: ["m4 4 8 8M12 4l-8 8"],
  plus: ["M8 3.2v9.6M3.2 8h9.6"],
  back: ["M10 3.2 5.2 8 10 12.8"],
  check: ["m3.5 8.5 3 3 6-7"],
  bookmark: ["M4.6 2.4h6.8v11.2L8 10.9l-3.4 2.7Z"],
  file: ["M3.4 2.4h5.4l3.8 3.8v7.4H3.4Z", "M8.6 2.4v3.9h3.8"],
  folder: ["M2 5.2a1.2 1.2 0 0 1 1.2-1.2h2.7l1.3 1.5h4.6A1.2 1.2 0 0 1 14 6.7v5.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8Z"],
  warn: ["M8 2.2 14.2 13H1.8z", "M8 6.5v3M8 11.3v.01"],
  terminal: ["m2.6 4.6 3.4 3.4-3.4 3.4M7.6 12h5.8"],
  pencil: ["M10.4 2.2 13.8 5.6 5.6 13.8 1.8 14.2 2.2 10.4Z", "M8.9 3.7 12.3 7.1"],
  trash: ["M2.6 4.2h10.8M6.1 4.2V2.6h3.8v1.6", "M3.9 4.2l.6 9h7l.6-9", "M6.6 6.6v4.2M9.4 6.6v4.2"],
  sparkle: ["M6.4 2.2 7.5 5.3 10.6 6.4 7.5 7.5 6.4 10.6 5.3 7.5 2.2 6.4 5.3 5.3Z", "M11.6 9.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6Z"],
  shield: ["M8 1.8 13 3.6v4.1c0 3-2.1 5.2-5 6.5-2.9-1.3-5-3.5-5-6.5V3.6Z"],
  note: ["M3 2.6h10v7.2l-3.6 3.6H3Z", "M13 9.8H9.4v3.6", "M5.4 5.6h5.2M5.4 8h3.2"],
} satisfies Record<string, Shape[]>;
export type IconName = keyof typeof ICONS;

/** An SVG element with attributes (and children). */
export function svg(tag: string, attrs: Record<string, string>, ...kids: Node[]): SVGElement {
  const n = env.doc.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids) n.appendChild(k);
  return n;
}

export function icon(name: IconName, cls?: string): SVGElement {
  return svg("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", ...(cls ? { class: cls } : {}) },
    ...(ICONS[name] as Shape[]).map((s) => (typeof s === "string" ? svg("path", { d: s }) : svg(s[0], s[1]))));
}

// ───────────────────────────── small things ─────────────────────────────

let uid = 0;
export const nextId = (prefix: string): string => `${prefix}${(++uid).toString(36)}`;

export function isMac(): boolean {
  const nav = env.win?.navigator;
  return /Mac|iPhone|iPad/i.test(nav?.platform || nav?.userAgent || "");
}

/** The shortcut badge for a custom prompt slot. */
export function slotLabel(slot: number): string {
  return isMac() ? `⌘⌃${slot}` : `Ctrl+Alt+${slot}`;
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
