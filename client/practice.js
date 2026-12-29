// @ts-check
/**
 * The practice network: the engine that runs contracts on every Stellar node,
 * compiled from `crates/local-network`, with the limits and prices of the test
 * network. It lives in this process or this tab, answers the same calls as a
 * public node, and needs no internet.
 */
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import { install } from "./install.js";
import { Network } from "./network.js";

export const PRACTICE_PASSPHRASE = "Cliquet practice network ; December 2026";
const FOREVER = 1_000_000;

export class PracticeNetwork extends Network {
  /** @param {any} exports of the compiled network */
  constructor(exports) {
    super({
      name: "practice",
      passphrase: PRACTICE_PASSPHRASE,
      rpcUrl: "http://practice.invalid",
      friendbotUrl: "http://practice.invalid",
    });
    this.wasm = exports;
    // What would go to a server goes to the engine.
    const post = async (/** @type {string} */ _url, /** @type {object} */ request) => ({
      data: this.answer(request),
    });
    Object.assign(this.server, { httpClient: { post } });
  }

  /** @param {BufferSource} wasm `artifacts/local_network.wasm` */
  static async start(wasm) {
    const module = await WebAssembly.compile(wasm);
    // A dependency declares browser functions it never needs here.
    /** @type {Record<string, Record<string, () => never>>} */
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => {
        throw new Error(`The practice network called ${name}.`);
      };
    }
    return new PracticeNetwork((await WebAssembly.instantiate(module, imports)).exports);
  }

  /** @param {object} request a JSON-RPC request */
  answer(request) {
    const bytes = new TextEncoder().encode(JSON.stringify(request));
    const at = this.wasm.allocate(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, at, bytes.length).set(bytes);
    const size = this.wasm.answer(at, bytes.length, BigInt(Math.floor(Date.now() / 1000)));
    const answer = new Uint8Array(this.wasm.memory.buffer, this.wasm.answer_at(), size);
    return JSON.parse(new TextDecoder().decode(answer));
  }

  /** @param {string} address @override */
  async fund(address) {
    const { error } = this.answer({
      jsonrpc: "2.0",
      id: 1,
      method: "friendbot",
      params: { address },
    });
    if (error) throw new Error(error.message);
  }
}

/**
 * A practice network with the contracts of the demo, as on the public one.
 * @param {(file: string) => Uint8Array} artifact
 */
export async function preparePractice(artifact) {
  const network = await PracticeNetwork.start(
    /** @type {BufferSource} */ (artifact("local_network")),
  );
  const banker = Keypair.random();
  const xlm = Asset.native();
  await network.fund(banker.publicKey());
  await network.send(Operation.createStellarAssetContract({ asset: xlm }), banker);
  const token = xlm.contractId(PRACTICE_PASSPHRASE);
  return { network, deployed: await install(network, artifact, token, FOREVER) };
}
