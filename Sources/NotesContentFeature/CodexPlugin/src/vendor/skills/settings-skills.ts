// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Zotero Agent plugin/src/ui/settings-skills.ts; see THIRD_PARTY_NOTICES.md.

import type { PanelSettings, SettingsHost, SkillEntry, SkillImport } from "./types.ts";
import { env, errMessage, h, icon, nextId, slotLabel } from "./dom.ts";
import type { Kid } from "./dom.ts";
import { addPrompt, editPrompt, removePrompt } from "./settings-model.ts";
import { section } from "./settings-parts.ts";
import { isOn, nameProblem, proposeSkill, setOn, slotOf, togglePin } from "./skills-model.ts";
import type { ItemRef } from "./skills-model.ts";
import { language, t } from "./i18n.ts";

export function skillsCard(host: SettingsHost, o: { save(update: (settings: PanelSettings) => Partial<PanelSettings> | null): Promise<boolean>; rerender(): void; createSkill?: () => void }): () => HTMLElement {
  let skills: SkillEntry[] | null = null;
  let loadErr = "";
  let editing: string | null = null; // "p:<id>" or "s:<name>"
  let promptDraft: { id: string; title: string; text: string } | null = null;
  let source: string | null = null; // the SKILL.md being edited
  let confirming: string | null = null;
  let loading = false;
  let adding: (SkillImport & { err: string }) | null = null;
  let msg = "";
  let timer: number | undefined;
  let card: HTMLElement | null = null;

  const say = (text: string) => { msg = text; env.win.clearTimeout(timer); timer = env.win.setTimeout(() => { msg = ""; o.rerender(); }, 5000); o.rerender(); };
  const load = () => {
    loading = true;
    return host.skills.list().then((l) => { skills = l; loadErr = ""; }, (e) => { loadErr = errMessage(e); })
      .finally(() => { loading = false; o.rerender(); });
  };
  const keyOf = (r: ItemRef) => (r.kind === "prompt" ? `p:${r.id}` : `s:${r.name}`);

  async function editSkill(name: string) {
    try { source = await host.skills.read(name); editing = `s:${name}`; } catch (e) { say(t("skills.openFailed", { error: errMessage(e) })); return; }
    o.rerender();
  }

  async function del(r: ItemRef) {
    confirming = null;
    try {
      if (r.kind === "prompt") await o.save((s) => ({ prompts: removePrompt(s.prompts, s.prompts.findIndex((p) => p.id === r.id)) }));
      else { await host.skills.remove(r.name); void load(); }
    } catch (e) { say(t("skills.deleteFailed", { error: errMessage(e) })); }
  }

  async function pick(folder = false) {
    try {
      const plan = await host.skills.pick(folder);
      if (plan) adding = { ...plan, err: "" };
    } catch (e) { say(t("skills.readFileFailed", { error: errMessage(e) })); }
    o.rerender();
    card?.querySelector(".imp")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  async function add() {
    if (!adding) return;
    const a = adding;
    if (!a.source) {
      const proposed = proposeSkill(a.text, "skill.md");
      a.name ||= proposed.name;
      a.description ||= proposed.description;
    }
    a.err = nameProblem(a.name, (skills ?? []).map((k) => k.name)) ?? (a.description.trim() ? "" : t("skills.needDescription"));
    if (a.err) { o.rerender(); return; }
    try {
      if (!a.text.trim()) { a.err = "请输入技能 Markdown。"; o.rerender(); return; }
      await host.skills.add(a, { name: a.name, description: a.description });
      adding = null;
      await load();
      say(t("skills.added", { name: a.name }));
    } catch (e) { a.err = errMessage(e); o.rerender(); }
  }

  // ───────────── rows ─────────────

  function row(r: ItemRef, title: string, desc: string, tag: string): HTMLElement[] {
    const s = host.getSettings();
    const key = keyOf(r);
    if (confirming === key) {
      return [h("div.sp.sp--confirm", { role: "group", "aria-label": t("history.deleteAsk", { title }) },
        h("span.sp__q", null, r.kind === "skill" ? t("skills.deleteSkillAsk", { name: r.name }) : t("skills.deletePromptAsk", { title })),
        h("button.btn.btn--sm.btn--danger", { type: "button", dataset: { fid: `del-yes:${key}` }, onclick: () => void del(r) }, t("common.delete")),
        h("button.btn.btn--sm", { type: "button", onclick: () => { confirming = null; o.rerender(); } }, t("common.cancel")))];
    }
    const slot = slotOf(s, r);
    const on = isOn(s, r);
    const pinBtn = h(`button.sp__pin${slot ? ".sp__pin--on" : ""}`, {
      type: "button", "aria-pressed": String(!!slot), dataset: { fid: `pin:${key}` }, disabled: on ? null : true,
      "aria-label": slot ? t("skills.unpinFor", { title, keys: slotLabel(slot) }) : t("skills.pinFor", { title }),
      title: slot ? t("skills.pinnedTip", { keys: slotLabel(slot) }) : t("skills.pinTip"),
      onclick: () => void o.save((current) => {
        const patch = togglePin(current, r);
        if (!patch) say(t("skills.fourPinned"));
        return patch;
      }),
    }, slot ? h("span.sp__slot", null, slotLabel(slot)) : icon("bookmark"));
    const sw = h("input", { type: "checkbox", role: "switch", checked: on, "aria-label": t("skills.useFor", { title }), dataset: { fid: `on:${key}` }, onchange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; void o.save((current) => setOn(current, r, on)); } });
    const out: HTMLElement[] = [h(`div.sp${on ? "" : ".sp--off"}${editing === key ? ".sp--open" : ""}`, null,
      h("div.sp__tx", null,
        h(`div.sp__t${r.kind === "skill" ? ".sp__t--cmd" : ""}`, { title }, title),
        h("div.sp__d", { title: desc || null }, h("span.sp__tag", null, tag), desc ? ` · ${desc}` : "")),
      h("div.sp__acts", null,
        pinBtn,
        h("label.switch.switch--sm", { title: on ? t("skills.onTip") : t("skills.off") }, sw, h("span.switch__track", null, h("span.switch__thumb"))),
        h("button.iconbtn.iconbtn--sm", { type: "button", "aria-label": t("skills.editFor", { title }), title: t("common.edit"), "aria-expanded": String(editing === key), dataset: { fid: `edit:${key}` },
          onclick: () => { if (editing === key) { editing = null; promptDraft = null; o.rerender(); } else if (r.kind === "skill") void editSkill(r.name); else { editing = key; o.rerender(); } } }, icon("pencil"))))];
    if (editing === key) out.push(r.kind === "prompt" ? promptEditor(r.id) : skillEditor(r.name));
    return out;
  }

  /** Delete lives in the editor, so a row stays one line at 300 px; it asks first, in the row's place. */
  const delBtn = (key: string, title: string) => h("button.btn.btn--sm.btn--quiet-danger.pe__del", { type: "button", "aria-label": t("history.deleteFor", { title }), dataset: { fid: `del:${key}` }, onclick: () => { confirming = key; editing = null; promptDraft = null; o.rerender(); } }, icon("trash"), t("common.delete"));

  function promptEditor(id: string): HTMLElement {
    const stored = host.getSettings().prompts.find((p) => p.id === id);
    if (!stored) return h("div");
    const draft = promptDraft?.id === id ? promptDraft : { id, title: stored.title, text: stored.text };
    promptDraft = draft;
    const finish = () => { editing = null; promptDraft = null; o.rerender(); };
    const save = async () => {
      const saved = await o.save((s) => ({
        prompts: editPrompt(s.prompts, s.prompts.findIndex((p) => p.id === id), { title: draft.title, text: draft.text }),
      }));
      if (saved && promptDraft?.id === id) finish();
    };
    return h("div.pe", null,
      h("input.input.input--sm", { type: "text", value: draft.title, maxlength: 160, placeholder: t("skills.promptTitle"), "aria-label": t("skills.promptTitleLabel"),
        dataset: { fid: `ptitle:${id}` }, oninput: (e: Event) => { draft.title = (e.target as HTMLInputElement).value; } }),
      h("textarea.input.pe__text", { rows: "3", text: draft.text, maxlength: 16000, placeholder: t("skills.promptText"), "aria-label": t("skills.promptTextLabel"),
        dataset: { fid: `ptext:${id}` }, oninput: (e: Event) => { draft.text = (e.target as HTMLTextAreaElement).value; } }),
      h("div.pe__acts", null, delBtn(`p:${id}`, draft.title || t("skills.thisPrompt")),
        h("button.btn.btn--sm.btn--solid", { type: "button", onclick: () => void save() }, t("common.save")),
        h("button.btn.btn--sm", { type: "button", onclick: finish }, t("common.cancel"))));
  }

  function skillEditor(name: string): HTMLElement {
    const ta = h("textarea.input.sp__src", { rows: "14", spellcheck: "false", dataset: { fid: `skill-text:${name}` }, "aria-label": `${name}: SKILL.md`, oninput: () => { source = (ta as HTMLTextAreaElement).value; } }) as HTMLTextAreaElement;
    ta.value = source ?? "";
    const saveSkill = async () => {
      try { await host.skills.write(name, ta.value); editing = null; source = null; await load(); say(t("skills.saved", { name })); } catch (e) { say(t("settings.saveFailed", { error: errMessage(e) })); }
    };
    return h("div.pe", null,
      h("div.sp__path", { title: `${name}/SKILL.md` }, icon("file"), h("span", null, `${name}/SKILL.md`)),
      ta,
      h("div.pe__acts", null,
        delBtn(`s:${name}`, `/${name}`),
        h("button.btn.btn--sm.btn--solid", { type: "button", onclick: () => void saveSkill() }, t("common.save")),
        h("button.btn.btn--sm", { type: "button", onclick: () => { editing = null; source = null; o.rerender(); } }, t("common.cancel"))));
  }

  // ───────────── adding a skill ─────────────

  function preview(a: NonNullable<typeof adding>): HTMLElement {
    const field = (label: string, value: string, fid: string, set: (v: string) => void, ph: string) =>
      h("label.field", null, h("span.field__l", null, label), h("input.input.input--sm", { type: "text", value, placeholder: ph, spellcheck: "false", dataset: { fid }, oninput: (e: Event) => set((e.target as HTMLInputElement).value) }));
    return h("div.imp", { role: "region", "aria-label": t("skills.addRegion") },
      h("div.imp__warn", { role: "note" }, icon("shield"), h("span", null, t("skills.safety"))),
      field(t("skills.name"), a.name, "imp:name", (v) => { a.name = v.trim(); }, "annotate-paper"),
      field(t("skills.description"), a.description, "imp:desc", (v) => { a.description = v; }, t("skills.descriptionPh")),
      a.source ? h("div.imp__h", null, a.source === "SKILL.md" ? "SKILL.md" : t("skills.becomes", { file: a.source }), h("span.imp__n", null, t("skills.chars", { n: a.text.length, count: a.text.length.toLocaleString(language()) }))) : null,
      a.source ? h("pre.imp__pre", { tabindex: "0", "aria-label": t("skills.fullText") }, a.text) :
        h("textarea.input.sp__src", { rows: "8", text: a.text, spellcheck: "false", placeholder: "粘贴 SKILL.md 全文", "aria-label": "技能 Markdown", dataset: { fid: "imp:text" },
          oninput: (event: Event) => { a.text = (event.target as HTMLTextAreaElement).value; } }),
      a.assets ? h("div.imp__files", null,
        h("div.imp__h", null, t("skills.copies")),
        h("ul.imp__list", null, [a.source, ...a.assets.map((item) => item.path)].map((file) => h("li", null, icon("check"), h("span.imp__f", null, file)))),
        a.skipped?.length ? [h("div.imp__h", null, t("skills.leavesOut")),
          h("ul.imp__list.imp__list--skip", null, a.skipped.map((item) => h("li", null, icon("close"), h("span.imp__f", null, item.path), h("span.imp__why", null, item.reason))))] : null) : null,
      a.err ? h("p.imp__err", { role: "alert" }, a.err) : null,
      h("div.imp__acts", null,
        h("button.btn.btn--sm.btn--solid", { type: "button", dataset: { fid: "imp:add" }, onclick: () => void add() }, t("skills.add")),
        h("button.btn.btn--sm", { type: "button", onclick: () => { adding = null; o.rerender(); } }, t("common.cancel"))));
  }

  return () => {
    if (!skills && !loadErr && !loading) void load();
    const s = host.getSettings();
    const rows: Kid[] = [];
    if (loadErr) rows.push(h("div.inlineerr", { role: "alert" }, icon("warn"), h("div.inlineerr__tx", null, h("div.inlineerr__t", null, t("skills.readFailed")), h("div.inlineerr__d", null, loadErr)), h("button.btn.btn--sm", { type: "button", onclick: () => { loadErr = ""; void load(); } }, t("common.tryAgain"))));
    else if (!skills) rows.push(h("div.sk-group", { "aria-busy": "true" }, h("div.sk.sk--field"), h("div.sk.sk--field")));
    else {
      for (const k of skills) rows.push(row({ kind: "skill", name: k.name }, `/${k.name}`, k.description, t("skills.tagSkill")));
    }
    for (const p of s.prompts) rows.push(row({ kind: "prompt", id: p.id }, p.title || (p.text ? p.text.slice(0, 60) : t("skills.untitledPrompt")), p.title ? p.text : "", t("skills.tagPrompt")));
    const sec = section(t("skills.title"), t("skills.desc"),
      h("div.sp__list", null, ...rows),
      adding ? preview(adding) : h("div.sp__btns", null,
        h("button.btn.btn--sm", { type: "button", dataset: { fid: "sp:add" }, onclick: () => void pick() }, icon("plus"), t("skills.addMore")),
        h("button.btn.btn--sm", { type: "button", dataset: { fid: "sp:add-folder" }, onclick: () => void pick(true) }, icon("folder"), "导入技能文件夹…"),
        h("button.btn.btn--sm", { type: "button", onclick: () => { adding = { name: "", description: "", text: "", source: "", err: "" }; o.rerender(); } }, "粘贴 Markdown…"),
        h("button.btn.btn--sm", { type: "button", dataset: { fid: "sp:new" }, onclick: () => { const id = nextId("p") + Date.now().toString(36); editing = `p:${id}`; void o.save((s) => ({ prompts: addPrompt(s.prompts, id) })); } }, icon("plus"), t("skills.newPrompt")),
        o.createSkill ? h("button.btn.btn--sm", { type: "button", onclick: o.createSkill }, icon("sparkle"), t("skills.create")) : null),
      msg ? h("p.sec__hint.sp__msg", { role: "status" }, msg) : null);
    sec.id = "skills";
    card = sec;
    return sec;
  };
}
