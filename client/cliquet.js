// @ts-check
/** The Cliquet contract, and any contract, from JavaScript. */
import { Address, contract, hash, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import { Refused } from "./network.js";
import { explain } from "./refusals.js";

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

/** @typedef {{ tag: "Lift", values: [number] } | { tag: "Replace", values: [Uint8Array] } | { tag: "Configure", values: [Config] }} Action */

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

  /** What a call would do and cost. @param {string} fn @param {object} args @param {string} [source] */
  simulate(fn, args, source) {
    return this.#named(this.network.simulate(this.operation(fn, args), source));
  }

  /** @param {string} fn @param {object} args */
  async read(fn, args) {
    const sim = await this.simulate(fn, args);
    return unwrap(this.spec.funcResToNative(fn, /** @type {any} */ (sim.result).retval));
  }

  /** @param {string} fn @param {object} args @param {Keypair} source @param {Keypair[]} [signers] */
  async send(fn, args, source, signers) {
    const operation = this.operation(fn, args);
    const receipt = await this.#named(this.network.send(operation, source, signers));
    if (receipt.returnValue) {
      receipt.value = unwrap(this.spec.funcResToNative(fn, receipt.returnValue));
    }
    return receipt;
  }

  /**
   * Puts a refused call on the ledger. See {@link Network.record}.
   * @param {string} fn @param {object} args @param {Keypair} source
   * @param {[string, object][]} views read-only calls that touch the same entries
   */
  record(fn, args, source, views) {
    const call = (/** @type {any[]} */ values) =>
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(this.id).toScAddress(),
        functionName: fn,
        args: values,
      });
    const values = this.spec.funcArgsToScVals(fn, args);
    const signed = xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      call(this.signedArgs(fn, values)),
    );
    const auth = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: signed, subInvocations: [] }),
    });
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(call(values)),
      auth: [auth],
    });
    const like = views.map(([view, viewArgs]) => this.operation(view, viewArgs));
    return this.network.record(operation, source, like);
  }

  /** What the caller signs: all the arguments, unless the contract says otherwise. @param {string} _fn @param {any[]} values */
  signedArgs(_fn, values) {
    return values;
  }

  /** Gives refusals the name the contract has for them. @template T @param {Promise<T>} call */
  async #named(call) {
    try {
      return await call;
    } catch (e) {
      if (e instanceof Refused) {
        const reason = explain(e.code, this.spec);
        if (reason) e.message = reason.name;
        Object.assign(e, { reason });
      }
      throw e;
    }
  }
}

/** Functions declared as `Result<T, _>` come back wrapped. @param {any} value */
function unwrap(value) {
  return value && typeof value.unwrap === "function" ? value.unwrap() : value;
}

export class Cliquet extends Contract {
  /** A guardian signs the hash of the code, not the code. @param {string} fn @param {any[]} values @override */
  signedArgs(fn, values) {
    if (fn !== "emergency") return values;
    const [tag, , code, ...rest] = values;
    return [tag, xdr.ScVal.scvBytes(sha256(scValToNative(code))), ...rest];
  }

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

  /**
   * Brings a live contract into the fleet, through its own upgrade function.
   * @param {Keypair} operator @param {string} tag @param {string} member
   * @param {string} upgrade @param {any[]} [more_args] what it takes after the hash
   */
  adopt(operator, tag, member, upgrade, more_args = []) {
    const args = { tag, member, operator: operator.publicKey(), upgrade, more_args };
    return this.send("adopt", args, operator);
  }

  /** @param {Keypair} signer @param {string} tag @param {Action} action */
  propose(signer, tag, action) {
    return this.send("propose", { tag, signer: signer.publicKey(), action }, signer);
  }

  /** @param {Keypair} signer @param {string} tag @param {number} id */
  approve(signer, tag, id) {
    return this.send("approve", { tag, signer: signer.publicKey(), id }, signer);
  }

  /** @param {Keypair} signer @param {string} tag @param {number} id @param {string} [witness] */
  execute(signer, tag, id, witness) {
    return this.send("execute", { tag, signer: signer.publicKey(), id, witness }, signer);
  }

  /**
   * An operation that deploys a contract straight into a fleet.
   * @param {string} deployer @param {string} tag @param {any[]} constructorArgs
   */
  deployMember(deployer, tag, constructorArgs) {
    return Operation.createCustomContract({
      address: Address.fromString(deployer),
      externalRef: { owner: Address.fromString(this.id), tag },
      constructorArgs,
      salt: randomBytes(32),
    });
  }
}

/** @param {number} length */
export function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** @param {Uint8Array} bytes */
export function sha256(bytes) {
  return new Uint8Array(hash(/** @type {any} */ (bytes)));
}

/** @param {Uint8Array} bytes */
export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
