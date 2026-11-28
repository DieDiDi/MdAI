// The context chips on the next message: what the host says the user is looking at (auto), chips the user
// pinned so they survive focus changes, chips the user dismissed until that item leaves focus, and chips
// added by hand with `@` or `+`.
import type { ChipSummary, ContextChip, EditorContext, EditorScope, PanelHost } from "../types.ts";
import { t } from "../i18n.ts";

export const selectionLabel = (c: ContextChip): string =>
  t(c.selectionSource === "preview" ? "chip.previewSelection" : "chip.selection");

export const summary = (c: ContextChip): ChipSummary => ({
  id: c.id, kind: c.kind, label: c.kind === "selection" ? selectionLabel(c) : c.label, ref: c.ref, ...(c.text ? { text: c.text.slice(0, 2000) } : {}),
});

export function sameSelection(a?: ContextChip, b?: ContextChip): boolean {
  return a?.id === b?.id && a?.text === b?.text &&
    a?.editableSelection === b?.editableSelection && a?.selectionRevision === b?.selectionRevision &&
    a?.selectionSource === b?.selectionSource && a?.previewUnmapped === b?.previewUnmapped;
}

export function hasUnmappedPreview(chips: ContextChip[]): boolean {
  return chips.some((chip) => chip.auto && chip.kind === "selection" &&
    chip.selectionSource === "preview" && chip.previewUnmapped === true);
}

export function resolveEditorScope(mode: EditorScope, draft: string, chips: ContextChip[], editor: EditorContext): Exclude<EditorScope, "auto"> {
  if (hasUnmappedPreview(chips)) return "ask";
  if (mode !== "auto") return mode;
  if (!editor.hasDocument) return "ask";
  const selection = chips.find((chip) => chip.kind === "selection" && chip.auto);
  if (selection) return selection.editableSelection ? "selection" : "ask";
  if (/光标|游標|在这里|在這裡|此处|此處|这里插入|這裡插入|at (?:the |my )?cursor|insert here/i.test(draft)) {
    return editor.canEditCursor ? "cursor" : "ask";
  }
  return editor.canEditDocument ? "document" : "ask";
}

export class ChipState {
  private added: ContextChip[] = [];
  private pinned = new Map<string, ContextChip>();
  private dismissed = new Map<string, ContextChip>();

  private host: Pick<PanelHost, "currentContext">;

  constructor(host: Pick<PanelHost, "currentContext">) { this.host = host; }

  /** The chips to show and send now. */
  current(explicitSelection?: ContextChip): ContextChip[] {
    let cur: ContextChip[] = [];
    try { cur = this.host.currentContext(); } catch { /* the glue is mid-switch */ }
    if (explicitSelection && !cur.some((chip) => chip.id === explicitSelection.id)) cur = [...cur, explicitSelection];
    const focused = new Map(cur.map((c) => [c.id, c]));
    for (const [id, dismissed] of this.dismissed) {
      const chip = focused.get(id);
      if (!chip || (chip.kind === "selection" && !sameSelection(chip, dismissed))) this.dismissed.delete(id);
    }
    const out = new Map<string, ContextChip>();
    for (const p of this.pinned.values()) out.set(p.id, { ...p, auto: true, pinned: true });
    for (const c of cur) if (!this.dismissed.has(c.id)) out.set(c.id, { ...c, auto: true, pinned: this.pinned.has(c.id) });
    for (const a of this.added) out.set(a.id, { ...a, auto: false });
    return [...out.values()];
  }

  /** Add a chip by hand; `pinned` (a drop) keeps it across sends until the user unpins or removes it. */
  add(c: ContextChip, pinned = false): void {
    this.added = [...this.added.filter((x) => x.id !== c.id), { ...c, auto: false, pinned }];
    this.dismissed.delete(c.id);
  }

  remove(c: ContextChip): void {
    if (c.auto) { this.dismissed.set(c.id, c); this.pinned.delete(c.id); }
    else this.added = this.added.filter((x) => x.id !== c.id);
  }

  togglePin(c: ContextChip): void {
    if (!c.auto) { this.added = this.added.map((x) => (x.id === c.id ? { ...x, pinned: !x.pinned } : x)); return; }
    if (this.pinned.has(c.id)) this.pinned.delete(c.id);
    else this.pinned.set(c.id, c);
  }

  /** After a send: hand-added chips were for that message only. */
  clearAdded(): void { this.added = this.added.filter((x) => x.pinned); }

  /** A new chat starts clean, pinned or not. */
  clearAll(): void { this.added = []; }
}
