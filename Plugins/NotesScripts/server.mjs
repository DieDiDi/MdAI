import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDirectory = process.env.PMASTER_PLUGIN_DATA_DIR;
const readyFile = process.env.PMASTER_PLUGIN_READY_FILE;
if (!dataDirectory || !readyFile) throw new Error("请从 MdAI 打开笔记脚本。");

const root = new URL("./", import.meta.url);
const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ...["plugin.js", "scripts/markdown.js", "scripts/advanced-markdown.js",
    "scripts/commands.js", "scripts/catalog.js", "scripts/custom-commands.js"]
    .map(file => ["/" + file, [file, "text/javascript; charset=utf-8"]]),
]);
const favoritesFile = join(dataDirectory, "script-favorites.json");
let pendingWrite = Promise.resolve();
let address;

function send(response, status, contentType, body) {
  response.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(body);
}

function json(response, status, body) {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(body));
}

function favorites(value) {
  if (Array.isArray(value) && value.length <= 256 &&
      value.every(id => typeof id === "string" && id.trim() && id.length <= 128)) {
    return [...new Set(value)];
  }
  return null;
}

async function saveFavorites(ids) {
  const file = favoritesFile + "." + randomUUID() + ".tmp";
  await mkdir(dataDirectory, { recursive: true });
  try {
    await writeFile(file, JSON.stringify(ids), { encoding: "utf8", flag: "wx", mode: 0o600 });
    await rename(file, favoritesFile);
  } finally {
    await rm(file, { force: true });
  }
}

const server = createServer(async (request, response) => {
  const path = request.url;
  const method = request.method;
  if (request.headers.host !== address || request.headers["sec-fetch-site"] === "cross-site") {
    json(response, 403, { error: "请求来源无效。" });
    return;
  }
  try {
    if (method === "GET" && files.has(path)) {
      const [file, mime] = files.get(path);
      send(response, 200, mime, await readFile(fileURLToPath(new URL(file, root))));
    } else if (method === "GET" && path === "/api/favorites") {
      await pendingWrite;
      const content = await readFile(favoritesFile, "utf8").catch(error => {
        if (error.code === "ENOENT") return "null";
        throw error;
      });
      json(response, 200, { favorites: favorites(JSON.parse(content)) });
    } else if (method === "PUT" && path === "/api/favorites") {
      if (request.headers.origin !== "http://" + address || request.headers["content-type"] !== "application/json") {
        json(response, 403, { error: "请求来源无效。" });
        return;
      }
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 65536) {
          json(response, 413, { error: "收藏数据过长。" });
          return;
        }
      }
      let ids;
      try { ids = favorites(JSON.parse(body)); }
      catch { ids = null; }
      if (!ids) {
        json(response, 400, { error: "收藏数据无效。" });
        return;
      }
      const write = pendingWrite.then(() => saveFavorites(ids));
      pendingWrite = write.catch(() => {});
      await write;
      json(response, 200, { favorites: ids });
    } else {
      json(response, 404, { error: "页面不存在。" });
    }
  } catch {
    json(response, 500, { error: "无法访问笔记脚本本地数据。" });
  }
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
address = "127.0.0.1:" + server.address().port;
const readyTemp = readyFile + ".tmp";
await writeFile(readyTemp, JSON.stringify({ url: "http://" + address }), { flag: "wx", mode: 0o600 });
await rename(readyTemp, readyFile);
process.stdin.resume();
process.stdin.once("end", () => server.close());
