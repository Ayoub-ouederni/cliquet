// @ts-check
/**
 * A copy of a few contracts, in this process, to find out what would have
 * happened. It takes entries from a network as calls ask for them, can go back
 * to how they were before some transactions, and plays calls as if everyone
 * had signed. It runs on the engine of the practice network, so on the one of
 * the real nodes. Nothing here can reach a network: there is nothing to sign
 * with, and nothing is sent.
 */
import {
  Account,
  Address,
  Operation,
  scValToNative,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { hex, sha256 } from "./cliquet.js";
import { moveOf } from "./history.js";
import { PracticeNetwork } from "./practice.js";

/** @typedef {import("./network.js").Network} Network */
/** @typedef {import("./history.js").Past} Past */
/** @typedef {import("./history.js").Move} Move */
/**
 * @typedef {object} Outcome of a call played on the copy
 * @property {boolean} ok
 * @property {number | null} code the error number, if a contract gave one
 * @property {string | null} origin the contract that gave it
 * @property {string | null} error
 * @property {xdr.ScVal | null} value
 * @property {Move[]} moves
 */

const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
/** How many entries a public node gives at once. */
const PAGE = 200;

export class Copy {
  /** The entries as they were, where that is not how they are now. @type {Map<string, string | null>} */
  past = new Map();
  /** The entries we asked the network about, found or not. @type {Set<string>} */
  asked = new Set();

  /** @param {Network} network where it comes from @param {PracticeNetwork} engine */
  constructor(network, engine) {
    this.network = network;
    this.engine = engine;
  }

  /** An empty copy. @param {Network} network @param {WebAssembly.Module} module of the practice network */
  static async of(network, module) {
    return new Copy(network, await PracticeNetwork.from(module));
  }

  /** Goes back to just before these transactions. @param {Past[]} transactions oldest first */
  rewind(transactions) {
    for (const { before } of transactions.toReversed())
      for (const [key, entry] of before) this.past.set(key, entry);
  }

  /** Puts entries here, whatever they were. @param {Map<string, string | null>} entries */
  put(entries) {
    for (const key of entries.keys()) this.asked.add(key);
    const list = [...entries].map(([key, entry]) => ({ key, xdr: entry }));
    this.#ask("setLedgerEntries", { entries: list });
  }

  /** @param {string} method @param {object} params */
  #ask(method, params) {
    const { result, error } = this.engine.answer({ jsonrpc: "2.0", id: 1, method, params });
    if (error) throw new Error(`The copy could not do it: ${error.message}`);
    return result;
  }

  /** Brings entries here. @param {string[]} keys in base64 */
  async #bring(keys) {
    // Public nodes refuse to be asked for the same one twice.
    const fresh = [...new Set(keys)].filter((key) => !this.asked.has(key));
    const elsewhere = fresh.filter((key) => !this.past.has(key));
    const entries = fresh.flatMap((key) => {
      const entry = this.past.get(key);
      return entry ? [{ key, xdr: entry }] : [];
    });
    for (let i = 0; i < elsewhere.length; i += PAGE) {
      const page = elsewhere.slice(i, i + PAGE).map((key) => xdr.LedgerKey.fromXdr(key, "base64"));
      const found = await this.network.server.getLedgerEntries(...page);
      for (const { key, val } of found.entries)
        entries.push({ key: key.toXdr("base64"), xdr: val.toXdr("base64") });
    }
    for (const key of fresh) this.asked.add(key);
    this.#ask("setLedgerEntries", { entries });
    return fresh.length > 0;
  }

  /**
   * Plays a call, and keeps what it changed unless told otherwise.
   * @param {xdr.Operation} operation @param {string} by who sends it
   * @param {{ keep?: boolean, ledger?: number, time?: number }} [when]
   * @returns {Promise<Outcome>}
   */
  async play(operation, by, { keep = true, ledger, time } = {}) {
    if (time) this.engine.behind = Math.floor(Date.now() / 1000) - time;
    const func = /** @type {any} */ (operation.body).value.hostFunction;
    const unsigned = Operation.invokeHostFunction({ func, auth: [] });
    const transaction = new TransactionBuilder(new Account(by, "0"), {
      fee: "100",
      networkPassphrase: this.engine.settings.passphrase,
    })
      .addOperation(unsigned)
      .setSorobanData(new SorobanDataBuilder().build())
      .setTimeout(0)
      .build()
      .toXdr();
    const params = { transaction, ...(ledger && { ledger }) };
    let done;
    // Each try can lead to entries the last one did not reach.
    do done = this.#ask("playTransaction", params);
    while (await this.#bring(done.missing));
    if (keep && done.result) done = this.#ask("playTransaction", { ...params, keep });
    const [, code] = /Error\(Contract, #(\d+)\)/.exec(done.error ?? "") ?? [];
    const events = done.events.map((/** @type {string} */ event) =>
      moveOf(xdr.ContractEvent.fromXdr(event, "base64")),
    );
    return {
      ok: Boolean(done.result),
      code: code ? Number(code) : null,
      origin: done.error ? originOf(done.diagnosticEventsXdr) : null,
      error: done.error?.split("\n")[0] ?? null,
      value: done.result ? xdr.ScVal.fromXdr(done.result, "base64") : null,
      moves: events.filter((/** @type {Move | null} */ move) => move !== null),
    };
  }

  /**
   * What a function answers, without changing anything. Null if it refuses.
   * @param {string} contract @param {string} fn @param {xdr.ScVal[]} [args]
   */
  async read(contract, fn, args = []) {
    const call = Operation.invokeContractFunction({ contract, function: fn, args });
    const { value } = await this.play(call, NOBODY, { keep: false });
    return value ? scValToNative(value) : null;
  }

  /** Has a contract run this code from now on. @param {string} contract @param {Uint8Array} code */
  async install(contract, code) {
    await this.play(Operation.uploadContractWasm({ wasm: code }), NOBODY);
    const key = instanceKey(contract);
    await this.#bring([key]);
    const { entries } = this.#ask("getLedgerEntries", { keys: [key] });
    if (entries.length === 0) throw new Error(`${contract} did not exist then.`);
    const entry = /** @type {any} */ (xdr.LedgerEntryData.fromXdr(entries[0].xdr, "base64"));
    const { ext, contract: owner, key: name, durability, val } = entry.value;
    const instance = xdr.ScVal.scvContractInstance(
      new xdr.ScContractInstance({
        executable: xdr.ContractExecutable.contractExecutableWasm(sha256(code)),
        storage: val.value.storage,
      }),
    );
    const data = new xdr.ContractDataEntry({
      ...{ ext, contract: owner, key: name, durability, val: instance },
    });
    const changed = xdr.LedgerEntryData.contractData(data).toXdr("base64");
    this.#ask("setLedgerEntries", { entries: [{ key, xdr: changed }] });
  }
}

/** The first contract to complain, in what the engine noticed. @param {string[]} events */
function originOf(events) {
  for (const text of events) {
    const { event } = xdr.DiagnosticEvent.fromXdr(text, "base64");
    const [what] = /** @type {any} */ (event.body).value.topics;
    if (what.type === "scvSymbol" && scValToNative(what) === "error" && event.contractId)
      return Address.contract(event.contractId.value).toString();
  }
  return null;
}

/** Where a contract says which code it runs. @param {string} contract */
export function instanceKey(contract) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXdr("base64");
}

/**
 * The fleet a contract is in, if it is in one.
 * @param {Network} network @param {string} contract
 * @returns {Promise<{ owner: string, tag: string } | { code: string }>} or the hash of its own code
 */
export async function runs(network, contract) {
  const key = xdr.LedgerKey.fromXdr(instanceKey(contract), "base64");
  const { entries } = await network.server.getLedgerEntries(key);
  if (entries.length === 0) throw new Error(`There is no contract ${contract} on this network.`);
  const { executable } = /** @type {any} */ (entries[0].val).value.val.value;
  if (executable.type === "contractExecutableWasm") return { code: hex(executable.value.value) };
  if (executable.type === "contractExecutableStellarAsset")
    throw new Error(`${contract} is a token of the network itself. It has no code to patch.`);
  const { executableOwner, tag } = executable.value;
  return { owner: Address.fromScAddress(executableOwner).toString(), tag: String(tag) };
}
