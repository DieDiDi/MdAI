import type {
  AgentRuntime, AgentSession, BackendId, BackendStatus, Catalog, ChatEvent, PromptInput, StartOpts,
} from "../vendor/zotero-agent/src/types.ts";

export interface EmbeddedHost {
  apiOrigin: string;
  token: string;
  parentOrigin: string;
  nonce: string;
}

export interface NotesBackendStatus extends BackendStatus {
  bridge?: { packageName: string; version: string; directory: string; installedVersion?: string; canInstall: boolean };
}

export const embeddedHost = (window as Window & { __notesAgentEmbed?: EmbeddedHost }).__notesAgentEmbed;

export async function api<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (embeddedHost) headers.Authorization = `Bearer ${embeddedHost.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(new URL(path, embeddedHost?.apiOrigin ?? location.origin), {
    headers,
    ...(body !== undefined ? { method: "POST", body: JSON.stringify(body), keepalive } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error = result?.error;
    throw new Error(typeof error === "string" ? error : (error?.message ?? `Agent 服务返回 ${response.status}`));
  }
  return result as T;
}

interface SessionDescription {
  connectionId: string;
  sessionId: string;
  backend: BackendId;
  account?: string;
  supportsImages: boolean;
  supportsEditorEdits?: boolean;
  canCompact: boolean;
  catalog: Catalog;
  defaultModel?: string;
}

class RemoteSession implements AgentSession {
  readonly sessionId: string;
  readonly backend: BackendId;
  readonly account?: string;
  readonly supportsImages: boolean;
  readonly supportsEditorEdits: boolean;
  canCompact: boolean;
  private readonly connectionId: string;
  private readonly initialModel?: string;
  private offered: Catalog;
  private readonly events: EventSource;
  private readonly listeners = new Set<(event: ChatEvent) => void>();
  private readonly connected: Promise<void>;
  private closed = false;
  private editorEdit?: PromptInput["editorEdit"];

  constructor(info: SessionDescription) {
    this.connectionId = info.connectionId;
    this.sessionId = info.sessionId;
    this.backend = info.backend;
    this.account = info.account;
    this.supportsImages = info.supportsImages;
    this.supportsEditorEdits = info.supportsEditorEdits === true;
    this.canCompact = info.canCompact;
    this.offered = info.catalog;
    this.initialModel = info.defaultModel ?? info.catalog.model;
    const url = new URL("/api/agent/events", embeddedHost?.apiOrigin ?? location.origin);
    url.searchParams.set("connectionId", info.connectionId);
    if (embeddedHost) url.searchParams.set("embed_token", embeddedHost.token);
    this.events = new EventSource(url);
    this.events.onmessage = ({ data }) => {
      let event: ChatEvent | { t: "editor_replace"; id: string; text: string };
      try { event = JSON.parse(data); } catch { return; }
      if (!event || typeof event.t !== "string") return;
      if (event.t === "editor_replace") {
        if (typeof event.id === "string" && typeof event.text === "string") {
          void this.applyEditorEdit(event.id, event.text);
        }
        return;
      }
      this.emit(event);
    };
    this.connected = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.events.close();
        reject(new Error("连接回复流超时。"));
      }, 8_000);
      this.events.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
    void this.connected.catch(() => {});
  }

  models() { return this.offered.models; }
  currentModel() { return this.offered.model; }
  defaultModel() { return this.initialModel; }
  modes() { return this.offered.modes; }
  currentMode() { return this.offered.mode; }
  efforts() { return this.offered.efforts; }
  currentEffort() { return this.offered.effort; }

  on(listener: (event: ChatEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: ChatEvent) {
    for (const listener of this.listeners) listener(event);
  }

  private async applyEditorEdit(id: string, text: string) {
    const target = this.editorEdit;
    this.editorEdit = undefined;
    let applied = false;
    let error: string | undefined;
    try {
      if (!target) throw new Error("本轮编辑授权已结束。");
      await target.replace(text);
      applied = true;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    this.emit({ t: "notice", level: applied ? "info" : "warn", message: applied ? "笔记已修改，可在编辑器中撤销。" : (error || "编辑器没有提交这次修改。") });
    await this.action("editorResult", { id, applied, error }).catch(() => {});
  }

  private async action(method: string, args: Record<string, unknown> = {}, keepalive = false) {
    const result = await api<{ catalog?: Catalog; canCompact?: boolean } | null>("/api/agent/action", {
      connectionId: this.connectionId, method, args,
    }, keepalive);
    if (result?.catalog) this.offered = result.catalog;
    if (typeof result?.canCompact === "boolean") this.canCompact = result.canCompact;
  }

  setModel(id: string) { return this.action("setModel", { id }); }
  setMode(id: string) { return this.action("setMode", { id }); }
  setEffort(id: string) { return this.action("setEffort", { id }); }

  async prompt(input: PromptInput) {
    await this.connected;
    const { editorEdit, ...prompt } = input;
    this.editorEdit = editorEdit;
    try {
      await this.action("prompt", { input: prompt, editorEdit: Boolean(editorEdit) });
    } finally {
      this.editorEdit = undefined;
    }
  }

  cancel() {
    this.editorEdit = undefined;
    return this.action("cancel");
  }
  compact() { return this.action("compact"); }
  respondPermission(id: string, optionId: string | null) {
    void this.action("permission", { id, optionId }).catch(() => {});
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.editorEdit = undefined;
    this.events.close();
    this.listeners.clear();
    await this.action("close", {}, true);
  }
}

export const agentRuntime = {
  detect: () => api<NotesBackendStatus[]>("/api/agents"),
  catalog: (backend) => api<Catalog>("/api/agent/catalog", { backend }),
  async start(options: StartOpts) {
    const description = await api<SessionDescription>("/api/agent/start", options);
    return new RemoteSession(description);
  },
} satisfies AgentRuntime;

export const installCodexBridge = () => api<null>("/api/agent/install-bridge", { backend: "codex" });
