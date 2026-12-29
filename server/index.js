// @ts-check
/**
 * The web server of the demo: the page, the compiled files, and the practice
 * network. It has no dependency and no configuration.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalNetwork } from "./local.js";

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
/** Larger than any transaction the network takes, in base64. */
const MAX_REQUEST = 512 * 1024;

/** @typedef {import("node:http").IncomingMessage} Request */
/** @typedef {import("node:http").ServerResponse} Response */

export class DemoServer {
  constructor() {
    this.local = new LocalNetwork();
    this.http = createServer((request, response) => {
      this.#handle(request, response).catch((e) => {
        console.error(e);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
  }

  /** @param {number} port 0 picks a free one @returns {Promise<string>} the address of the page */
  listen(port) {
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      // Only this computer can reach it.
      this.http.listen(port, "127.0.0.1", () => {
        const address = /** @type {import("node:net").AddressInfo} */ (this.http.address());
        resolve(`http://localhost:${address.port}`);
      });
    });
  }

  close() {
    this.http.closeAllConnections();
    this.http.close();
  }

  /** @param {Request} request @param {Response} response */
  async #handle(request, response) {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/practice/rpc" && request.method === "POST") {
      const body = await read(request);
      if (body === null) return void response.writeHead(413).end();
      return void send(response, 200, ".json", this.local.answer(body));
    }
    if (url.pathname === "/practice/friendbot/") {
      try {
        this.local.fund(url.searchParams.get("addr") ?? "");
        return void send(response, 200, ".json", "{}");
      } catch (e) {
        return void send(response, 400, ".json", JSON.stringify({ detail: String(e) }));
      }
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return void response.writeHead(405).end();
    }
    await this.#file(url.pathname, request, response);
  }

  /** @param {string} path @param {Request} request @param {Response} response */
  async #file(path, request, response) {
    if (path === "/") path = "/index.html";
    const prefix = Object.keys(FOLDERS).find((p) => path.startsWith(p)) ?? "/";
    const folder = ROOT + FOLDERS[/** @type {keyof typeof FOLDERS} */ (prefix)];
    const file = normalize(folder + decodeURIComponent(path.slice(prefix.length)));
    const found = file.startsWith(folder) && (await stat(file).catch(() => null))?.isFile();
    if (!found) return void send(response, 404, ".html", "Not found");
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    if (request.method === "HEAD") return void response.end();
    createReadStream(file).pipe(response);
  }
}

/** @param {Response} response @param {number} status @param {string} type @param {string} body */
function send(response, status, type, body) {
  response.writeHead(status, { "content-type": TYPES[type] });
  response.end(body);
}

/** @param {Request} request @returns {Promise<string | null>} null if it is too long */
async function read(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_REQUEST) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString();
}
