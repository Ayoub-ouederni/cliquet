// @ts-check
/**
 * Talking to a Stellar network: simulate, sign, send, wait, and turn every
 * refusal into an error with a readable name.
 */
import {
  Address,
  authorizeEntry,
  BASE_FEE,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

/** @typedef {import("@stellar/stellar-sdk").Keypair} Keypair */
/** @typedef {import("@stellar/stellar-sdk").xdr.Operation} Op */
/** @typedef {import("@stellar/stellar-sdk").xdr.ScVal} ScVal */

/**
 * @typedef {object} NetworkSettings
 * @property {string} name
 * @property {string} passphrase
 * @property {string} rpcUrl
 * @property {string} friendbotUrl
 * @property {string} [explorerUrl]
 */

/** @type {NetworkSettings} */
export const TESTNET = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
};

/** A contract or the host said no. `code` is the contract's error number. */
export class Refused extends Error {
  /** @param {string} detail @param {number | null} code */
  constructor(detail, code) {
    super(code === null ? detail.split("\n")[0] : `contract error ${code}`);
    this.name = "Refused";
    this.code = code;
    this.detail = detail;
  }
}

/**
 * @typedef {object} Receipt
 * @property {string} hash
 * @property {number} ledger
 * @property {ScVal | undefined} returnValue
 * @property {any} value the return value, as plain JavaScript
 * @property {number} instructions declared by the transaction
 * @property {bigint} fee charged, in stroops
 */

export class Network {
  /** @param {NetworkSettings} settings */
  constructor(settings) {
    this.settings = settings;
    const allowHttp = settings.rpcUrl.startsWith("http://");
    this.server = new rpc.Server(settings.rpcUrl, { allowHttp });
  }

  /** @param {"tx" | "contract" | "account"} kind @param {string} id */
  link(kind, id) {
    const { explorerUrl } = this.settings;
    return explorerUrl ? `${explorerUrl}/${kind}/${id}` : null;
  }

  /** Creates and funds an account with the test network's faucet. @param {string} address */
  async fund(address) {
    const url = `${this.settings.friendbotUrl}/?addr=${address}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`The faucet answered ${response.status}. Try again.`);
    for (let i = 0; i < 30; i++) {
      if (await this.server.getAccount(address).catch(() => null)) return;
      await sleep(1000);
    }
    throw new Error("The faucet's payment did not arrive.");
  }

  /**
   * Runs an operation against the current ledger without sending anything.
   * @param {Op} operation @param {string} source
   */
  async simulate(operation, source) {
    const account = await this.server.getAccount(source);
    const tx = this.#build(account, operation);
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw refusal(sim.error);
    return { tx, sim };
  }

  /** Calls a read-only function. @param {string} contract @param {string} fn @param {ScVal[]} args @param {string} source */
  async read(contract, fn, args, source) {
    const op = Operation.invokeContractFunction({ contract, function: fn, args });
    const { sim } = await this.simulate(op, source);
    return sim.result && scValToNative(sim.result.retval);
  }

  /**
   * Simulates, signs, sends, and waits for the result.
   * @param {Op} operation
   * @param {Keypair} source pays the fee
   * @param {Keypair[]} [signers] other accounts whose authorization is needed
   * @returns {Promise<Receipt>}
   */
  async send(operation, source, signers = []) {
    let { tx, sim } = await this.simulate(operation, source.publicKey());
    if (rpc.Api.isSimulationRestore(sim)) {
      await this.#restore(sim, source);
      ({ tx, sim } = await this.simulate(operation, source.publicKey()));
    }
    if (signers.length > 0) {
      const signed = await this.#authorize(operation, sim, signers);
      ({ tx, sim } = await this.simulate(signed, source.publicKey()));
    }
    const ready = rpc.assembleTransaction(tx, sim).build();
    ready.sign(source);
    return this.#submit(ready);
  }

  /** Sends classic operations, which need no simulation. @param {Op[]} operations @param {Keypair} source */
  async sendClassic(operations, source) {
    const account = await this.server.getAccount(source.publicKey());
    const tx = this.#build(account, ...operations);
    tx.sign(source);
    return this.#submit(tx);
  }

  /** @param {any} account @param {Op[]} operations */
  #build(account, ...operations) {
    const fee = String(Number(BASE_FEE) * 10);
    const builder = new TransactionBuilder(account, {
      fee,
      networkPassphrase: this.settings.passphrase,
    });
    for (const op of operations) builder.addOperation(op);
    return builder.setTimeout(120).build();
  }

  /** @param {Op} operation @param {any} sim @param {Keypair[]} signers */
  async #authorize(operation, sim, signers) {
    const validUntil = sim.latestLedger + 60;
    const auth = [];
    for (const entry of sim.result?.auth ?? []) {
      const { credentials } = entry;
      const owner =
        credentials.type === "sorobanCredentialsAddress"
          ? Address.fromScAddress(credentials.address.address).toString()
          : null;
      const signer = signers.find((s) => s.publicKey() === owner);
      auth.push(
        signer
          ? await authorizeEntry(entry, signer, validUntil, this.settings.passphrase)
          : entry,
      );
    }
    const func = /** @type {any} */ (operation.body).value.hostFunction;
    return Operation.invokeHostFunction({ func, auth });
  }

  /** @param {any} sim @param {Keypair} source */
  async #restore(sim, source) {
    const account = await this.server.getAccount(source.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: String(Number(BASE_FEE) * 10 + Number(sim.restorePreamble.minResourceFee)),
      networkPassphrase: this.settings.passphrase,
    })
      .setSorobanData(sim.restorePreamble.transactionData.build())
      .addOperation(Operation.restoreFootprint({}))
      .setTimeout(120)
      .build();
    tx.sign(source);
    await this.#submit(tx);
  }

  /** @param {import("@stellar/stellar-sdk").Transaction} tx @returns {Promise<Receipt>} */
  async #submit(tx) {
    let sent = await this.server.sendTransaction(tx);
    for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 5; i++) {
      await sleep(2000);
      sent = await this.server.sendTransaction(tx);
    }
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      throw new Error(`The network did not take the transaction: ${sent.status}`);
    }
    const done = await this.server.pollTransaction(sent.hash, { attempts: 60 });
    if (done.status === "NOT_FOUND") throw new Error(`No news of transaction ${sent.hash}`);
    if (done.status === "FAILED") {
      const error = new Refused("The transaction was refused on the ledger.", null);
      throw Object.assign(error, { hash: sent.hash });
    }
    return {
      hash: sent.hash,
      ledger: done.ledger,
      returnValue: done.returnValue,
      value: done.returnValue && scValToNative(done.returnValue),
      fee: BigInt(done.resultXdr.feeCharged),
      instructions: 0,
    };
  }
}

/** @param {string} error as reported by the simulation */
function refusal(error) {
  const code = /Error\(Contract, #(\d+)\)/.exec(error);
  return new Refused(error, code ? Number(code[1]) : null);
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
