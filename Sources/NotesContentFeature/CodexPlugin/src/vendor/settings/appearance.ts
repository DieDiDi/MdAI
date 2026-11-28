// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Zotero Agent plugin/src/ui/appearance.ts; see THIRD_PARTY_NOTICES.md.

// How the panel looks: glass, accent colour, background, text size, density. The pure part (validation, the accent's
// colours by WCAG contrast) is unit-tested; `Look` writes the choice onto the panel's root as data attributes and CSS
// variables, so a change shows at once and nothing re-renders. The CSS that reads them is styles-look.ts.
import type { AppearanceKey as Key } from "./appearance-i18n.ts";

export interface Appearance {
  /** Translucent surfaces over a soft backdrop; off is the flat look. */
  glass: boolean;
  /** "" = monochrome; otherwise "#rrggbb". */
  accent: string;
  /** "none", a preset gradient's id (ui/appearance.ts BACKGROUNDS), or "image" (the picture saved by chooseImage). */
  background: string;
  /** The saved picture's original file name, "" when there is none (the picture itself is a file in the data dir, not a pref). */
  image: string;
  /** 0-100: how much of the picture shows through the veil. */
  imageVisibility: number;
  /** 0-20 px. */
  imageBlur: number;
  textSize: "small" | "default" | "large";
  density: "compact" | "comfortable";
}

export interface AppearanceHost {
  getSettings(): { appearance: Appearance };
  chooseImage(): Promise<{ name: string; dataUrl: string } | null>;
  loadImage(): Promise<string | null>;
  removeImage(): Promise<void>;
}

const IMAGE_URL = /^data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/]+={0,2}$/i;
export function isAppearanceImage(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2 * 1024 * 1024 && IMAGE_URL.test(value);
}


export const DEFAULT_APPEARANCE: Appearance = {
  glass: true, accent: "", background: "none", image: "", imageVisibility: 50, imageBlur: 0, textSize: "default", density: "comfortable",
};

/** The swatches, each a light and a dark colour (`name` is its message key). The first, Mono (our ink), is the default and is saved as "". */
export const ACCENTS: { id: string; name: Key; light: string; dark: string }[] = [
  { id: "", name: "accent.mono", light: "#16181d", dark: "#e6e8eb" },
  { id: "#cc2936", name: "accent.red", light: "#cc2936", dark: "#ff7b86" },
  { id: "#d9480f", name: "accent.orange", light: "#d9480f", dark: "#ff922b" },
  { id: "#2b8a3e", name: "accent.green", light: "#2b8a3e", dark: "#69db7c" },
  { id: "#0b7285", name: "accent.teal", light: "#0b7285", dark: "#66d9e8" },
  { id: "#2563c9", name: "accent.blue", light: "#2563c9", dark: "#79a8ff" },
  { id: "#6741d9", name: "accent.violet", light: "#6741d9", dark: "#b197fc" },
];

/** Drawn by CSS (styles-look.ts), so they cost no bytes and follow light and dark: the glow (three faint washes of colour)
 * and soft gradients. "none" (Plain, the default) is just the paper. */
export const BACKGROUNDS: { id: string; name: Key }[] = [
  { id: "glow", name: "bg.glow" },
  { id: "mist", name: "bg.mist" },
  { id: "dawn", name: "bg.dawn" },
  { id: "sage", name: "bg.sage" },
  { id: "dusk", name: "bg.dusk" },
  { id: "sand", name: "bg.sand" },
];

const HEX = /^#[0-9a-f]{6}$/i;

/** Saved appearance (any shape, from prefs) to a complete, valid one: each field checked on its own, so one bad value never resets the rest. */
export function readAppearance(raw: unknown): Appearance {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_APPEARANCE;
  const num = (v: unknown, min: number, max: number, def: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def);
  const oneOf = <T extends string>(v: unknown, list: readonly T[], def: T): T => (list.includes(v as T) ? (v as T) : def);
  const image = typeof s.image === "string" ? s.image.slice(0, 120) : "";
  const accent = typeof s.accent === "string" && HEX.test(s.accent) ? s.accent.toLowerCase() : "";
  return {
    glass: typeof s.glass === "boolean" ? s.glass : d.glass,
    accent,
    background: oneOf(s.background, ["none", ...BACKGROUNDS.map((b) => b.id), ...(image ? ["image"] : [])], "none"),
    image,
    imageVisibility: num(s.imageVisibility, 0, 100, d.imageVisibility),
    imageBlur: num(s.imageBlur, 0, 20, d.imageBlur),
    textSize: oneOf(s.textSize, ["small", "default", "large"] as const, d.textSize),
    density: oneOf(s.density, ["compact", "comfortable"] as const, d.density),
  };
}

// ───────────────────────────── colour ─────────────────────────────

type RGB = [number, number, number];
const rgb = (hex: string): RGB => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const toHex = (c: number[]): string => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `hex` moved toward `to` in 5% steps until it reaches `ratio` against `bg` (unchanged if it already does). */
export function reach(hex: string, bg: string, ratio: number, to: string): string {
  const a = rgb(hex), b = rgb(to);
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const c = toHex([0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t));
    if (contrast(c, bg) >= ratio) return c;
  }
  return to;
}

// What accent text sits on, the hardest case in each theme: the light paper (cards are lighter still), and in dark the
// lightest surface, a glass card (#262a31), which is lighter than the paper.
const PAPER = { light: "#f5f6f7", dark: "#262a31" };
const INK = "#16181d";

/** Text on an accent fill: white or our ink, whichever reads better. */
export const textOn = (fill: string): string => (contrast(fill, "#ffffff") >= contrast(fill, INK) ? "#ffffff" : INK);

/**
 * The CSS variables for an accent, per theme: the fill (`--accent`, the swatch's own colour; a custom one is lifted in dark
 * mode only as far as it needs to stay visible, 3:1), the text-safe version (`--accent-ink`, 4.5:1 on the paper, for links
 * and labels), and the colour of text on the fill (`--on-accent`).
 */
export function accentVars(accent: string): Record<string, string> {
  const preset = ACCENTS.find((a) => a.id === accent);
  const light = preset?.light ?? accent;
  const dark = preset?.dark ?? reach(accent, PAPER.dark, 3, "#ffffff");
  return {
    "--accent-l": light, "--accent-d": dark,
    "--accent-ink-l": reach(light, PAPER.light, 4.5, "#000000"), "--accent-ink-d": reach(dark, PAPER.dark, 4.5, "#ffffff"),
    "--on-accent-l": textOn(light), "--on-accent-d": textOn(dark),
  };
}

// ───────────────────────────── applying it ─────────────────────────────

/** Puts an appearance on the panel's root element. Owns the background picture, read from the host once, when first shown. */
export class Look {
  private el: HTMLElement;
  private host: Pick<AppearanceHost, "getSettings" | "loadImage">;
  private image: string | null = null;
  private loading = false;
  private loadVersion = 0;
  private stopTheme: () => void;

  constructor(el: HTMLElement, host: Pick<AppearanceHost, "getSettings" | "loadImage">) {
    this.el = el;
    this.host = host;
    const { documentElement, defaultView } = el.ownerDocument;
    const media = defaultView?.matchMedia("(prefers-color-scheme: dark)");
    const syncTheme = () => {
      const theme = documentElement.getAttribute("app-theme");
      el.dataset.theme = theme === "light" || theme === "dark" ? theme : media?.matches ? "dark" : "light";
    };
    syncTheme();
    media?.addEventListener("change", syncTheme);
    const observer = defaultView && new defaultView.MutationObserver(syncTheme);
    observer?.observe(documentElement, { attributes: true, attributeFilter: ["app-theme"] });
    this.stopTheme = () => {
      observer?.disconnect();
      media?.removeEventListener("change", syncTheme);
    };
  }

  dispose(): void {
    this.stopTheme();
    this.loadVersion++;
  }

  /** The saved look, or `a`: a change being previewed (a slider being dragged) before it is saved. */
  apply(a: Appearance = this.host.getSettings().appearance): void {
    const { el } = this;
    const wantsImage = a.background === "image" && !!a.image;
    Object.assign(el.dataset, {
      glass: a.glass ? "on" : "off", size: a.textSize, density: a.density,
      bg: wantsImage ? (this.image ? "image" : "none") : a.background,
    });
    const vars: Record<string, string> = {
      ...accentVars(a.accent),
      // The veil is the panel's paper laid over the picture: at full visibility 30% of it stays, so text keeps its contrast.
      "--bg-veil": `${Math.round(100 - a.imageVisibility * 0.7)}%`,
      "--bg-blur": `${a.imageBlur}px`,
    };
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
    // The contract with the diagrams: data-accent="custom" only when the user chose an accent other than mono.
    if (a.accent) el.dataset.accent = "custom"; else delete el.dataset.accent;
    if (wantsImage && !this.image && !this.loading) {
      this.loading = true;
      const version = this.loadVersion;
      this.host.loadImage().then((url) => {
        if (version === this.loadVersion && isAppearanceImage(url)) this.setImage(url);
      }, () => {}).finally(() => { this.loading = false; });
    }
  }

  /** A picture just chosen (or null: removed). */
  setImage(url: string | null): void {
    this.loadVersion++;
    this.image = isAppearanceImage(url) ? url : null;
    if (this.image) this.el.style.setProperty("--bg-img", `url("${this.image}")`);
    else this.el.style.removeProperty("--bg-img");
    this.apply();
  }
}
