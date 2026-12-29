// @ts-check
/**
 * The demo bank: three vaults that share one fleet, and the people around
 * them. Every visitor gets their own, with keys made on the spot.
 */
import {
  Address,
  Contract as Id,
  Keypair,
  Operation,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Cliquet, Contract, hex, randomBytes } from "./cliquet.js";

/** @typedef {import("./network.js").Network} Network */

export const XLM = 10_000_000n;
/** @param {number | bigint} xlm */
export const units = (xlm) => BigInt(xlm) * XLM;
/** @param {bigint} units */
export const inXlm = (units) => Number(units) / Number(XLM);

/** The vault functions that lend money out: two doors to the same room. */
export const LENDING_DOORS = [
  { function: "borrow", amount_arg: 1 },
  { function: "borrow_to", amount_arg: 2 },
];
export const WITHDRAW_DOOR = { function: "withdraw", amount_arg: 1 };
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
    const [{ entries }, fleet, code] = await Promise.all([
      this.network.server.getLedgerEntries(...instances, ...balances),
      this.cliquet.read("fleet", { tag }),
      this.cliquet.read("live_code", { tag }),
    ]);
    const found = new Map(entries.map(({ key, val }) => [key.toXdr("base64"), val]));
    const valueOf = (/** @type {xdr.LedgerKey} */ key) =>
      /** @type {any} */ (found.get(key.toXdr("base64")))?.contractData.val;
    const caps = fleet.guards.filter((/** @type {any} */ guard) => guard.rule.tag === "Cap");
    return {
      code: hex(code),
      vaults: vaults.map((_, i) => {
        const counted = counters(valueOf(instances[i]));
        const left = caps.map(
          (/** @type {any} */ { number, rule }) => rule.values[0] - (counted.get(number) ?? 0n),
        );
        const balance = valueOf(balances[i]);
        return {
          balance: balance ? scValToNative(balance).amount : 0n,
          left: left.length
            ? left.reduce((/** @type {bigint} */ a, /** @type {bigint} */ b) => (a < b ? a : b))
            : null,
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
   * @param {import("./cliquet.js").Rule} rule
   */
  emergency(code, doors, rule) {
    const { guardian } = this.people;
    return this.cliquet.emergency(guardian, this.tag, code, doors, rule, this.vaults[0].id);
  }
}

/** Where a token keeps what a contract owns. @param {string} token @param {string} owner */
function balanceKey(token, owner) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(token).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(owner).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/** What the guards counted so far in a contract, by guard number. @param {any} instance */
function counters(instance) {
  /** @type {Map<number, bigint>} */
  const counted = new Map();
  for (const { key, val } of instance.instance.storage ?? []) {
    const [, number] = /^_clq(\d+)$/.exec(key.type === "scvSymbol" ? String(key.sym) : "") ?? [];
    if (number) counted.set(Number(number), scValToNative(val));
  }
  return counted;
}
