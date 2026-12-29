// @ts-check
/**
 * The demo bank: three vaults that share one fleet, and the people around
 * them. Every visitor gets their own, with keys made on the spot.
 */
import { Address, Contract as Id, Keypair, Operation, scValToNative } from "@stellar/stellar-sdk";
import { Cliquet, Contract, hex, randomBytes } from "./cliquet.js";
import { counts, left } from "./rules.js";
import { balanceKey } from "./token.js";

/** @typedef {import("./network.js").Network} Network */

export const XLM = 10_000_000n;
/** @param {number | bigint} xlm */
export const units = (xlm) => BigInt(xlm) * XLM;
/** @param {bigint} units */
export const inXlm = (units) => Number(units) / Number(XLM);

/** The vault functions that lend money out: two doors to the same room. */
export const LENDING_DOORS = [
  { function: "borrow", arg: 1 },
  { function: "borrow_to", arg: 2 },
];
export const WITHDRAW_DOOR = { function: "withdraw", arg: 1 };
/** What nobody can take from the customers, not even a guardian. */
export const PROTECTED = ["withdraw", "repay"];

/**
 * @typedef {object} People
 * @property {Keypair} owner runs the bank, is its first signer, and its customer
 * @property {Keypair} partner the second signer
 * @property {Keypair} guardian
 * @property {Keypair} thief
 */

/** @returns {People} */
export function newPeople() {
  return {
    owner: Keypair.random(),
    partner: Keypair.random(),
    guardian: Keypair.random(),
    thief: Keypair.random(),
  };
}

export class Bank {
  /**
   * @param {Network} network @param {Cliquet} cliquet @param {People} people
   * @param {string} tag @param {string[]} vaults @param {Uint8Array} vaultWasm
   * @param {string} token
   */
  constructor(network, cliquet, people, tag, vaults, vaultWasm, token) {
    this.network = network;
    this.cliquet = cliquet;
    this.people = people;
    this.tag = tag;
    this.vaults = vaults.map((id) => new Contract(network, id, vaultWasm));
    this.token = token;
  }

  /**
   * Funds the accounts, opens a fleet, and deploys and fills its vaults.
   * @param {Network} network
   * @param {any} deployment from `deployments/`
   * @param {{ cliquet: Uint8Array, cliquet_playground: Uint8Array, demo_vault: Uint8Array }} wasm
   * @param {{ people?: People, deposit?: bigint, delay?: bigint, vaults?: number }} [options]
   */
  static async create(network, deployment, wasm, options = {}) {
    const { people = newPeople(), deposit = units(2_500), delay = 60n, vaults = 3 } = options;
    const { owner, partner, guardian, thief } = people;
    await Promise.all([owner, guardian].map((key) => network.fund(key.publicKey())));

    const accounts = [partner, thief].map((key) =>
      Operation.createAccount({ destination: key.publicKey(), startingBalance: "1000" }),
    );
    const playground = new Contract(
      network,
      deployment.playground.contract,
      wasm.cliquet_playground,
    );
    const config = {
      guardians: [guardian.publicKey()],
      signers: [owner.publicKey(), partner.publicKey()],
      threshold: 2,
      delay,
      protected: PROTECTED,
      keep_alive: 30 * 17_280,
    };
    const [created] = await Promise.all([
      playground.send(
        "create_bank",
        {
          cliquet: deployment.cliquet.contract,
          team: owner.publicKey(),
          customer: owner.publicKey(),
          name: `bank-${Array.from(randomBytes(4), (b) => (b % 36).toString(36)).join("")}`,
          vault_code: wasm.demo_vault,
          config,
          token: deployment.token,
          vaults,
          deposit,
        },
        owner,
      ),
      network.sendClassic(accounts, guardian),
    ]);
    const cliquet = new Cliquet(network, deployment.cliquet.contract, wasm.cliquet);
    const { tag, vaults: ids } = created.value;
    const bank = new Bank(network, cliquet, people, tag, ids, wasm.demo_vault, deployment.token);
    return { bank, receipt: created };
  }

  /**
   * What the vaults hold, the code they run, and what its caps still let out.
   * @returns {Promise<{ code: string, vaults: { balance: bigint, left: bigint | null }[] }>}
   */
  async look() {
    const { tag, vaults } = this;
    const instances = vaults.map((vault) => new Id(vault.id).getFootprint());
    const balances = vaults.map((vault) => balanceKey(this.token, vault.id));
    const [{ entries, latestLedger }, fleet, code] = await Promise.all([
      this.network.server.getLedgerEntries(...instances, ...balances),
      this.cliquet.read("fleet", { tag }),
      this.cliquet.read("live_code", { tag }),
    ]);
    const found = new Map(entries.map(({ key, val }) => [key.toXdr("base64"), val]));
    const valueOf = (/** @type {import("@stellar/stellar-sdk").xdr.LedgerKey} */ key) =>
      /** @type {any} */ (found.get(key.toXdr("base64")))?.contractData.val;
    const caps = fleet.guards.filter((/** @type {any} */ { rule }) => counts(rule));
    const now = { Seconds: Math.floor(Date.now() / 1000), Ledgers: latestLedger };
    return {
      code: hex(code),
      vaults: vaults.map((_, i) => {
        const counted = counters(valueOf(instances[i]));
        /** @type {bigint[]} */
        const rooms = caps.map((/** @type {any} */ { number, rule }) =>
          left(rule, counted.get(number), now),
        );
        const balance = valueOf(balances[i]);
        return {
          balance: balance ? scValToNative(balance).amount : 0n,
          left: rooms.length ? rooms.reduce((a, b) => (a < b ? a : b)) : null,
        };
      }),
    };
  }

  /** The code all vaults run now, read from the ledger. */
  liveCode() {
    return this.network.codeOf(this.vaults[0].id);
  }

  /** @param {number} vault @param {bigint} amount */
  steal(vault, amount) {
    const { thief } = this.people;
    return this.vaults[vault].send("borrow", { borrower: thief.publicKey(), amount }, thief);
  }

  /** @param {number} vault @param {bigint} amount */
  withdraw(vault, amount) {
    const { owner } = this.people;
    return this.vaults[vault].send("withdraw", { to: owner.publicKey(), amount }, owner);
  }

  /**
   * @param {Uint8Array} code @param {import("./cliquet.js").Door[]} doors
   * @param {import("./rules.js").Rule} rule
   */
  emergency(code, doors, rule) {
    const { guardian } = this.people;
    return this.cliquet.emergency(guardian, this.tag, code, doors, rule, this.vaults[0].id);
  }
}

/**
 * What the guards wrote down so far in a contract, by guard number.
 * @param {any} instance
 */
function counters(instance) {
  /** @type {Map<number, { used: bigint, since: number }>} */
  const counted = new Map();
  for (const { key, val } of instance.instance.storage ?? []) {
    const name = key.type === "scvSymbol" ? String(key.sym) : "";
    const [, kind, digits] = /^_cl([qt])(\d+)$/.exec(name) ?? [];
    if (!kind) continue;
    const count = counted.get(Number(digits)) ?? { used: 0n, since: 0 };
    if (kind === "q") count.used = scValToNative(val);
    else count.since = Number(scValToNative(val));
    counted.set(Number(digits), count);
  }
  return counted;
}
