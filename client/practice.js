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
    /** What was sent here, oldest first. @type {string[]} */
    this.sent = [];
    /** How late its clock is, in seconds. It is only late when a story needs a past. */
    this.behind = 0;
    // What would go to a server goes to the engine.
    const post = async (/** @type {string} */ _url, /** @type {object} */ request) => ({
      data: this.answer(request),
    });
    Object.assign(this.server, { httpClient: { post } });
  }

  /** @param {BufferSource} wasm `artifacts/local_network.wasm` */
  static async start(wasm) {
    return this.from(await WebAssembly.compile(wasm));
  }

  /** @param {WebAssembly.Module} module */
  static async from(module) {
    // A dependency declares browser functions it never needs here.
    /** @type {Record<string, Record<string, () => never>>} */
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => {
        throw new Error(`The practice network called ${name}.`);
      };
    }
    return new this((await WebAssembly.instantiate(module, imports)).exports);
  }

  /** The time there, in seconds. */
  now() {
    return Math.floor(Date.now() / 1000) - this.behind;
  }

  /**
   * Lets time go by, on a network whose clock is late: ledgers close as often
   * as on a real one. @param {number} seconds
   */
  pass(seconds) {
    this.behind = Math.max(0, this.behind - seconds);
    const ask = (/** @type {string} */ method, /** @type {object} */ params) =>
      this.answer({ jsonrpc: "2.0", id: 1, method, params }).result;
    const { sequence } = ask("getLatestLedger", {});
    ask("setLedgerEntries", { entries: [], ledger: sequence + Math.ceil(seconds / 5) });
  }

  /** @param {object} request a JSON-RPC request */
  answer(request) {
    const bytes = new TextEncoder().encode(JSON.stringify(request));
    const at = this.wasm.allocate(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, at, bytes.length).set(bytes);
    const size = this.wasm.answer(at, bytes.length, BigInt(this.now()));
    const text = new Uint8Array(this.wasm.memory.buffer, this.wasm.answer_at(), size);
    const answer = JSON.parse(new TextDecoder().decode(text));
    if (answer.result?.status === "PENDING") this.sent.push(answer.result.hash);
    return answer;
  }

  /** @param {string[]} _accounts @param {number} _ledger @override */
  async sentBy(_accounts, _ledger) {
    // There are so few that whoever asks can look at them all.
    return [...new Set(this.sent)];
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
 * @param {number} [behind] how late its clock is, in seconds
 */
export async function preparePractice(artifact, behind = 0) {
  const network = await PracticeNetwork.start(
    /** @type {BufferSource} */ (artifact("local_network")),
  );
  network.behind = behind;
  const banker = Keypair.random();
  const xlm = Asset.native();
  await network.fund(banker.publicKey());
  await network.send(Operation.createStellarAssetContract({ asset: xlm }), banker);
  const token = xlm.contractId(PRACTICE_PASSPHRASE);
  return { network, deployed: await install(network, artifact, token, FOREVER) };
}
