# Zotero Agent

The portable UI, localization, session runtime and defaults are vendored from the Zotero Agent plugin at commit `71df195e77f83a035a5379fec946bd4b0b41c38e`. The upstream source and its license apply to the vendored files. [Zotero Agent source](https://github.com/54yyyu/zotero-mcp/tree/71df195e77f83a035a5379fec946bd4b0b41c38e/plugin)

The NotesAgent adapters provide Markdown sources, browser persistence and an independent process spawner. The local host uses a dedicated working directory and asks the Agent for read-only answers. The corresponding vendored change allows regular locked Claude Code conversations to persist and keeps temporary catalog probes ephemeral.

The adapted UI adds a host method for attaching Markdown files. The adapted settings and English and Simplified Chinese text reflect the available Markdown controls.
