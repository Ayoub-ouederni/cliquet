// @ts-check
/**
 * `npm start`: serves the page to this computer. It has no dependency and no
 * configuration, so it runs in a fresh clone without installing anything.
 */
import { createReadStream, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
/** What the browser may ask for, and where it is. */
const FOLDERS = { "/artifacts/": "artifacts/", "/deployments/": "deployments/", "/": "web/dist/" };
/** @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** @param {string} path @returns {Promise<string | null>} the file it stands for */
async function find(path) {
  if (path === "/") path = "/index.html";
  const prefix = Object.keys(FOLDERS).find((p) => path.startsWith(p)) ?? "/";
  const folder = join(ROOT, FOLDERS[/** @type {keyof typeof FOLDERS} */ (prefix)]);
  const file = join(folder, decodeURIComponent(path.slice(prefix.length)));
  if (!file.startsWith(folder)) return null;
  const found = await stat(file).catch(() => null);
  return found?.isFile() ? file : null;
}

export function demoServer() {
  return createServer(async (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const file = await find(pathname).catch(() => null);
    if (!file) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).pipe(response);
  });
}

/**
 * @param {import("node:http").Server} server @param {number} port 0 picks a free one
 * @returns {Promise<string>} the address of the page, which only this computer can reach
 */
export function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve(`http://localhost:${address.port}`);
    });
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 4103);
  try {
    const address = await listen(demoServer(), port);
    console.log(`The Always Open Bank is at ${address}\nPress Ctrl+C to close it.`);
  } catch (e) {
    if (/** @type {any} */ (e).code !== "EADDRINUSE") throw e;
    console.error(`Port ${port} is taken. Try another one: PORT=8080 npm start`);
    process.exitCode = 1;
  }
}
