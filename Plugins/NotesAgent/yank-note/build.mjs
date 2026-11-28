import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    origin: { type: "string", default: "http://127.0.0.1:43178" },
    "token-file": { type: "string" },
    html: { type: "string", default: join(here, "../web/index.html") },
    out: { type: "string", default: join(here, "dist/plugin-notes-agent.js") },
  },
});

const url = new URL(values.origin);
if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
    url.pathname !== "/" || url.hash || url.search || url.username || url.password) {
  throw new Error("--origin must be a local service origin with a port, such as http://127.0.0.1:43178");
}
if (!values["token-file"]) {
  throw new Error("Pass --token-file with the local NotesAgent service embed-token path.");
}
const token = readFileSync(values["token-file"], "utf8").trim();
if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) {
  throw new Error("The NotesAgent embed token file is invalid.");
}

const htmlPath = resolve(values.html);
const webDirectory = dirname(htmlPath);

function attribute(attrs, name) {
  const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return found?.[1] ?? found?.[2];
}

function readAsset(asset) {
  if (!asset) throw new Error("The panel includes an asset without a path.");
  const path = asset.replace(/^(?:\.\/|\/)/, "");
  if (!/^[\w./-]+$/.test(path) || path.startsWith("/") || path.split("/").includes("..")) {
    throw new Error(`Expected a bundled local asset: ${asset}`);
  }
  const direct = join(webDirectory, path);
  return readFileSync(existsSync(direct) ? direct : join(webDirectory, "../dist", path), "utf8");
}

const html = readFileSync(htmlPath, "utf8")
  .replace(/<link\b([^>]*)>/gi, (tag, attrs) => {
    if (attribute(attrs, "rel") !== "stylesheet") return tag;
    return `<style>${readAsset(attribute(attrs, "href")).replace(/<\/style/gi, "<\\/style")}</style>`;
  })
  .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_, attrs, body) => {
    const src = attribute(attrs, "src");
    const type = attribute(attrs, "type") === "module" ? ' type="module"' : "";
    const script = (src ? readAsset(src) : body).replace(/<\/script/gi, "<\\/script");
    return `<script nonce="__NOTES_AGENT_NONCE__"${type}>${script}</script>`;
  });
if (!/<head\b[^>]*>/i.test(html)) throw new Error("The panel HTML requires an explicit head element.");

const output = resolve(values.out);
mkdirSync(dirname(output), { recursive: true });
const source = readFileSync(join(here, "panel.js"), "utf8");
const config = JSON.stringify({ apiOrigin: url.origin, token, html });
writeFileSync(output, `;(function () {\n${source}\nregisterNotesAgent(${config});\n})();\n`, { mode: 0o600 });
chmodSync(output, 0o600);
console.log(output);
