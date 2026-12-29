// @ts-check
/** The Cliquet contract, from JavaScript. */
import { Address, contract, hash, Operation } from "@stellar/stellar-sdk";

/** @typedef {import("./network.js").Network} Network */
/** @typedef {import("@stellar/stellar-sdk").Keypair} Keypair */

/** @typedef {{ function: string, amount_arg: number }} Door */
/** @typedef {{ tag: "Close" } | { tag: "Cap", values: [bigint] }} Rule */

/**
 * @typedef {object} Config
 * @property {string[]} guardians
 * @property {string[]} signers
 * @property {number} threshold
 * @property {bigint} delay seconds
 * @property {string[]} protected
 * @property {number} keep_alive ledgers
 */

/** @type {Rule} */
export const CLOSE = { tag: "Close" };
/** @param {bigint} total @returns {Rule} */
export const cap = (total) => ({ tag: "Cap", values: [total] });

/** A contract whose interface is read from its own Wasm. */
export class Contract {
  /** @param {Network} network @param {string} id @param {Uint8Array} wasm */
  constructor(network, id, wasm) {
    this.network = network;
    this.id = id;
    this.spec = contract.Spec.fromWasm(wasm);
  }

  /** @param {string} fn @param {object} args by name */
  operation(fn, args) {
    return Operation.invokeContractFunction({
      contract: this.id,
      function: fn,
      args: this.spec.funcArgsToScVals(fn, args),
    });
  }

  /** @param {string} fn @param {object} args @param {string} source any funded account */
  async read(fn, args, source) {
    const { sim } = await this.network.simulate(this.operation(fn, args), source);
    return unwrap(this.spec.funcResToNative(fn, /** @type {any} */ (sim.result).retval));
  }

  /** @param {string} fn @param {object} args @param {Keypair} source @param {Keypair[]} [signers] */
  async send(fn, args, source, signers) {
    const receipt = await this.network.send(this.operation(fn, args), source, signers);
    if (receipt.returnValue) {
      receipt.value = unwrap(this.spec.funcResToNative(fn, receipt.returnValue));
    }
    return receipt;
  }
}

/** Functions declared as `Result<T, _>` come back wrapped. @param {any} value */
function unwrap(value) {
  return value && typeof value.unwrap === "function" ? value.unwrap() : value;
}

export class Cliquet extends Contract {
  /**
   * @param {Keypair} creator @param {string} name @param {Uint8Array} code
   * @param {Config} config
   */
  open(creator, name, code, config) {
    return this.send("open", { creator: creator.publicKey(), name, code, config }, creator);
  }

  /**
   * @param {Keypair} guardian @param {string} tag @param {Uint8Array} code
   * @param {Door[]} doors @param {Rule} rule @param {string} [witness]
   */
  emergency(guardian, tag, code, doors, rule, witness) {
    const args = { tag, guardian: guardian.publicKey(), code, doors, rule, witness };
    return this.send("emergency", args, guardian);
  }

  /** An operation that deploys a contract into a fleet. @param {string} deployer @param {string} tag @param {any[]} constructorArgs @param {Uint8Array} salt */
  deployMember(deployer, tag, constructorArgs, salt) {
    return Operation.createCustomContract({
      address: Address.fromString(deployer),
      externalRef: { owner: Address.fromString(this.id), tag },
      constructorArgs,
      salt,
    });
  }
}

/** @param {Uint8Array} bytes */
export function sha256(bytes) {
  return hash(/** @type {any} */ (bytes));
}

/** @param {Uint8Array} bytes */
export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
