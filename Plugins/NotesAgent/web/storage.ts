import { api } from "./agent-client.ts";
import type { ChatEvent, SavedSession } from "../vendor/zotero-agent/src/types.ts";

interface TranscriptRecord {
  session: SavedSession;
  events: ChatEvent[];
}

function chatKey(id: string) { return `session:${id}`; }

export async function createStorage() {
  const values = new Map(Object.entries(await api<Record<string, string>>("/api/storage")));
  const writes = new Map<string, Promise<void>>();

  function read<T>(key: string): T | undefined {
    const value = values.get(key);
    return value === undefined ? undefined : JSON.parse(value) as T;
  }

  function save(key: string, value: unknown): Promise<void> {
    const json = value === null ? null : JSON.stringify(value);
    if (json === null) values.delete(key);
    else values.set(key, json);
    const body = { key, value: json };
    const previous = writes.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      const keepalive = new TextEncoder().encode(JSON.stringify(body)).length < 48_000;
      await api("/api/storage", body, keepalive);
    });
    writes.set(key, pending);
    const clear = () => { if (writes.get(key) === pending) writes.delete(key); };
    void pending.then(clear, clear);
    return pending;
  }

  return {
    read,
    save,
    async sessions(): Promise<SavedSession[]> {
      return [...values.keys()].filter((key) => key.startsWith("session:"))
        .flatMap((key) => read<TranscriptRecord>(key)?.session ?? [])
        .sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async loadEvents(id: string): Promise<ChatEvent[]> {
      return read<TranscriptRecord>(chatKey(id))?.events ?? [];
    },
    async appendEvent(session: SavedSession, event: ChatEvent): Promise<void> {
      const key = chatKey(session.id);
      const record = read<TranscriptRecord>(key);
      await save(key, { session, events: [...(record?.events ?? []), event] });
    },
    deleteSession(id: string) { return save(chatKey(id), null); },
    async renameSession(id: string, title: string) {
      const key = chatKey(id);
      const record = read<TranscriptRecord>(key);
      if (!record) throw new Error("找不到这条对话。");
      await save(key, { ...record, session: { ...record.session, title, titleLocked: true } });
    },
    async clearHistory() {
      await Promise.all([...values.keys()].filter((key) => key.startsWith("session:")).map((key) => save(key, null)));
    },
  };
}
