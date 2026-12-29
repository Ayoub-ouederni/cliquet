// @ts-check
/**
 * The practice network: `crates/local-network` compiled to Wasm, behind the
 * same JSON-RPC calls as a public node.
 */
import { readFileSync } from "node:fs";

export const LOCAL_PASSPHRASE = "Cliquet practice network ; December 2026";

export class LocalNetwork {
  constructor() {
    const file = new URL("../artifacts/local_network.wasm", import.meta.url);
    const module = new WebAssembly.Module(readFileSync(file));
    // A dependency declares browser functions it never needs here.
    /** @type {Record<string, Record<string, () => never>>} */
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => {
        throw new Error(`the practice network called ${name}`);
      };
    }
    this.wasm = /** @type {any} */ (new WebAssembly.Instance(module, imports).exports);
  }

  /** @param {string} request a JSON-RPC request @returns {string} the answer */
  answer(request) {
    const bytes = new TextEncoder().encode(request);
    const at = this.wasm.allocate(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, at, bytes.length).set(bytes);
    const size = this.wasm.answer(at, bytes.length, BigInt(Math.floor(Date.now() / 1000)));
    return new TextDecoder().decode(
      new Uint8Array(this.wasm.memory.buffer, this.wasm.answer_at(), size),
    );
  }

  /** Gives an account its first money. @param {string} address */
  fund(address) {
    const request = { jsonrpc: "2.0", id: 1, method: "friendbot", params: { address } };
    const { error } = JSON.parse(this.answer(JSON.stringify(request)));
    if (error) throw new Error(error.message);
  }
}
