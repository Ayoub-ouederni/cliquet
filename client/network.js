// @ts-check
/**
 * Talking to a Stellar network: simulate, sign, send, wait, and turn every
 * refusal into an error that carries the contract's own error number.
 */
import {
  Account,
  Address,
  authorizeEntry,
  BASE_FEE,
  Operation,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

/** @typedef {import("@stellar/stellar-sdk").Keypair} Keypair */
/** @typedef {import("@stellar/stellar-sdk").xdr.Operation} Op */
/** @typedef {import("@stellar/stellar-sdk").xdr.ScVal} ScVal */
/** @typedef {import("@stellar/stellar-sdk").Transaction} Transaction */
/** @typedef {import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionSuccessResponse} Simulation */

/**
 * @typedef {object} NetworkSettings
 * @property {string} name
 * @property {string} passphrase
 * @property {string} rpcUrl
 * @property {string} friendbotUrl
 * @property {string} [explorerUrl]
 * @property {string} [horizonUrl] knows which transactions an account sent
 */

/** @type {NetworkSettings} */
export const TESTNET = {
  name: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorerUrl: "https://stellar.expert/explorer/testnet",
  horizonUrl: "https://horizon-testnet.stellar.org",
};

/** Where a network keeps what one transaction may read and write. */
const LIMITS = xdr.LedgerKey.configSetting(
  new xdr.LedgerKeyConfigSetting({
    configSettingId: xdr.ConfigSettingId.configSettingContractLedgerCostV0,
  }),
);

/** Simulations need a source account, but it does not have to exist. */
const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** How long a transaction can wait for its ledger, in seconds. */
const VALID = 120;

/** Under this, in bytes, a transaction is never too large. */
const LARGE = 100_000;

/**
 * Whether a node says it has a problem of its own, such as a full queue, and
 * not that the request is wrong. @param {number} [code] of a JSON-RPC error
 */
const ownFault = (code = 0) => code === -32603 || (code <= -32000 && code >= -32099);

/** A contract or the network said no. */
export class Refused extends Error {
  /**
   * @param {string} message
   * @param {{ code?: number | null, detail?: string, hash?: string, stale?: boolean }} [more]
   */
  constructor(message, { code = null, detail = message, hash, stale = false } = {}) {
    super(message);
    this.name = "Refused";
    /** The contract's error number, or null if the network itself refused. */
    this.code = code;
    this.detail = detail;
    /** The transaction, if the refusal was recorded on the ledger. */
    this.hash = hash;
    /** Whether the contract got new code after the call was prepared. */
    this.stale = stale;
  }
}

/**
 * @typedef {object} Receipt
 * @property {string} hash
 * @property {number} ledger
 * @property {number} closedAt when that ledger closed, in seconds
 * @property {ScVal | undefined} returnValue
 * @property {any} value the return value, as plain JavaScript
 * @property {bigint} fee charged, in stroops
 * @property {string | null} [overtaken] the first try, when a patch arrived just before it
 */

export class Network {
  /** @param {NetworkSettings} settings */
  constructor(settings) {
    this.settings = settings;
    const allowHttp = settings.rpcUrl.startsWith("http://");
    this.server = new rpc.Server(settings.rpcUrl, { allowHttp });
    /** The last ledger we heard of. */
    this.ledger = 0;
    const { httpClient } = this.server;
    const post = (/** @type {string} */ url, /** @type {object} */ request) =>
      retry(() => this.#ask(httpClient, url, request));
    Object.assign(this.server, { httpClient: { post } });
  }

  /**
   * Asks a node. A public address hides several of them, not always at the same
   * ledger: one that has not seen yet what another told us counts as no answer.
   * Asking twice is harmless, even to send: a transaction is only applied once.
   * @param {any} client @param {string} url @param {object} request
   */
  async #ask(client, url, request) {
    const answer = await client.post(url, request, { timeout: 20_000 });
    const { result, error } = answer.data;
    if (ownFault(error?.code)) throw new Error(error.message);
    if (result?.latestLedger < this.ledger) throw new Error("This node is late.");
    this.ledger = result?.latestLedger ?? this.ledger;
    return answer;
  }

  /** @param {"tx" | "contract" | "account"} kind @param {string} id */
  link(kind, id) {
    const { explorerUrl } = this.settings;
    return explorerUrl ? `${explorerUrl}/${kind}/${id}` : null;
  }

  /** Creates and funds an account with the network's faucet. @param {string} address */
  async fund(address) {
    await retry(async () => {
      const response = await fetch(`${this.settings.friendbotUrl}/?addr=${address}`);
      // 400 can mean that an earlier try did fund it, and that its answer was lost.
      if (response.ok || response.status === 400) return;
      throw Object.assign(new Error(`The faucet answered ${response.status}.`), { response });
    });
    for (let i = 0; i < 30; i++) {
      if (await this.server.getAccount(address).catch(() => null)) return;
      await sleep(500);
    }
    throw new Error("The faucet's payment did not arrive.");
  }

  /** The bytes a contract runs right now, read from the ledger. @param {string} contract */
  async codeOf(contract) {
    return new Uint8Array(await this.server.getContractWasmByContractId(contract));
  }

  /** Code installed on the network, by its hash. @param {string} hash in hexadecimal */
  async wasmOf(hash) {
    return new Uint8Array(await this.server.getContractWasmByHash(hash, "hex"));
  }

  /**
   * The transactions some accounts sent since a ledger, 200 at most for each.
   * @param {string[]} accounts @param {number} ledger @returns {Promise<string[]>} their hashes
   */
  async sentBy(accounts, ledger) {
    const { horizonUrl } = this.settings;
    if (!horizonUrl) throw new Error("Nobody to ask.");
    const lists = await Promise.all(
      accounts.map(async (account) => {
        const url = `${horizonUrl}/accounts/${account}/transactions?order=desc&limit=200`;
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (!response.ok) throw new Error(`Horizon answered ${response.status}.`);
        return (await response.json())._embedded.records;
      }),
    );
    return lists
      .flat()
      .filter((/** @type {any} */ tx) => tx.successful && tx.ledger >= ledger)
      .map((/** @type {any} */ tx) => tx.hash);
  }

  /**
   * Runs an operation against the current ledger without sending anything.
   * @param {Op} operation @param {string} [source] @returns {Promise<Simulation>}
   */
  async simulate(operation, source = NOBODY) {
    const tx = this.#build(new Account(source, "0"), [operation]);
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const code = /Error\(Contract, #(\d+)\)/.exec(sim.error);
      const message = code ? `contract error ${code[1]}` : sim.error.split("\n")[0];
      throw new Refused(message, { code: code && Number(code[1]), detail: sim.error });
    }
    const { writeBytes } = sim.transactionData.build().resources;
    // New code is written whole, so patching a large contract can be too much.
    if (writeBytes > LARGE) await this.#checkSize(writeBytes);
    return sim;
  }

  /**
   * A simulation does not say that the network will not take a transaction
   * because it writes too much. @param {number} needed in bytes
   */
  async #checkSize(needed) {
    const { entries } = await this.server.getLedgerEntries(LIMITS);
    const { txMaxWriteBytes: limit } = /** @type {any} */ (entries[0].val).value.value;
    if (needed <= limit) return;
    const [allowed, asked] = [limit, needed].map((n) => n.toLocaleString("en-US"));
    throw new Refused(`This writes ${asked} bytes, and one transaction can write ${allowed}.`);
  }

  /**
   * Simulates, signs, sends, and waits for the result. A call prepared just
   * before a patch does not mention the new code, and fails if it arrives just
   * after. It is then prepared again, once, and the receipt says so.
   * @param {Op} operation
   * @param {Keypair} source pays the fee
   * @param {Keypair[]} [signers] other accounts whose authorization is needed
   * @param {boolean} [again] whether this is the second try
   * @returns {Promise<Receipt>}
   */
  async send(operation, source, signers = [], again = false) {
    const payer = source.publicKey();
    let [account, sim] = await Promise.all([this.#account(payer), this.simulate(operation, payer)]);
    if (rpc.Api.isSimulationRestore(sim)) {
      await this.#restore(sim, source);
      [account, sim] = await Promise.all([this.#account(payer), this.simulate(operation, payer)]);
    }
    if (signers.length > 0) {
      operation = await this.#authorize(operation, sim, signers);
      sim = await this.simulate(operation, payer);
    }
    const tx = rpc.assembleTransaction(this.#build(account, [operation]), sim).build();
    tx.sign(source);
    return this.#submit(tx).catch(async (e) => {
      if (!(e instanceof Refused && e.stale) || again) throw e;
      return { ...(await this.send(operation, source, signers, true)), overtaken: e.hash };
    });
  }

  /**
   * Sends classic operations, which need no simulation.
   * @param {Op[]} operations @param {Keypair} source @param {Keypair[]} [signers]
   */
  async sendClassic(operations, source, signers = []) {
    const tx = this.#build(await this.#account(source.publicKey()), operations);
    tx.sign(source, ...signers);
    return this.#submit(tx);
  }

  /**
   * Sends a call that the simulation refused, so that the refusal is on the
   * ledger for anyone to check. A refused simulation does not say which entries
   * the call needs, so `views` are read-only calls that touch the same ones.
   * @param {Op} operation with the authorizations it needs
   * @param {Keypair} source @param {Op[]} views
   * @returns {Promise<{ hash: string, code: number | null }>} the failed
   *   transaction, and the error number the network gives for it
   */
  async record(operation, source, views) {
    const [account, ...sims] = await Promise.all([
      this.#account(source.publicKey()),
      ...views.map((view) => this.simulate(view)),
    ]);
    const all = sims.map((sim) => sim.transactionData.build());
    const keys = all.flatMap((d) => [
      ...d.resources.footprint.readOnly,
      ...d.resources.footprint.readWrite,
    ]);
    const unique = new Map(keys.map((key) => [String(key.toXdr("base64")), key]));
    const total = (/** @type {(r: any) => number} */ of) =>
      all.reduce((sum, d) => sum + Number(of(d.resources)), 0);
    const fee = 5_000_000n + 3n * sims.reduce((sum, sim) => sum + BigInt(sim.minResourceFee), 0n);
    const data = new SorobanDataBuilder()
      .setReadOnly([...unique.values()])
      .setResources(
        2 * total((r) => r.instructions) + 10_000_000,
        total((r) => r.diskReadBytes) + 5_000,
        0,
      )
      .setResourceFee(fee)
      .build();
    const tx = this.#build(account, [operation], { fee: Number(fee), data });
    tx.sign(source);
    try {
      await this.#submit(tx);
    } catch (e) {
      if (e instanceof Refused && e.hash) return { hash: e.hash, code: e.code };
      throw e;
    }
    throw new Error("The call was refused a moment ago, and went through now.");
  }

  /**
   * Keeps ledger entries alive for this many ledgers from now.
   * @param {import("@stellar/stellar-sdk").xdr.LedgerKey[]} keys @param {number} ledgers
   * @param {Keypair} source
   */
  async extend(keys, ledgers, source) {
    const account = await this.#account(source.publicKey());
    const operations = [Operation.extendFootprintTtl({ extendTo: ledgers })];
    const data = new SorobanDataBuilder().setReadOnly(keys).build();
    const sim = await this.server.simulateTransaction(
      this.#build(account, operations, { fee: 0, data }),
    );
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const tx = this.#build(await this.#account(source.publicKey()), operations, {
      fee: Number(sim.minResourceFee),
      data: sim.transactionData.build(),
    });
    tx.sign(source);
    return this.#submit(tx);
  }

  /** @param {string} address */
  #account(address) {
    return this.server.getAccount(address);
  }

  /** @param {Account} account @param {Op[]} operations @param {{ fee: number, data: any }} [soroban] */
  #build(account, operations, soroban) {
    const builder = new TransactionBuilder(account, {
      fee: String(Number(BASE_FEE) * 10 + (soroban?.fee ?? 0)),
      networkPassphrase: this.settings.passphrase,
    });
    for (const operation of operations) builder.addOperation(operation);
    if (soroban) builder.setSorobanData(soroban.data);
    return builder.setTimeout(VALID).build();
  }

  /** @param {Op} operation @param {Simulation} sim @param {Keypair[]} signers */
  async #authorize(operation, sim, signers) {
    const validUntil = sim.latestLedger + 60;
    const auth = await Promise.all(
      (sim.result?.auth ?? []).map((entry) => {
        const { credentials } = entry;
        if (credentials.type !== "sorobanCredentialsAddress") return entry;
        const owner = Address.fromScAddress(credentials.address.address).toString();
        const signer = signers.find((s) => s.publicKey() === owner);
        return signer ? authorizeEntry(entry, signer, validUntil, this.settings.passphrase) : entry;
      }),
    );
    const func = /** @type {any} */ (operation.body).value.hostFunction;
    return Operation.invokeHostFunction({ func, auth });
  }

  /** Brings back entries the ledger has archived. @param {any} sim @param {Keypair} source */
  async #restore(sim, source) {
    const { transactionData, minResourceFee } = sim.restorePreamble;
    const account = await this.#account(source.publicKey());
    const tx = this.#build(account, [Operation.restoreFootprint({})], {
      fee: Number(minResourceFee),
      data: transactionData.build(),
    });
    tx.sign(source);
    await this.#submit(tx);
  }

  /** @param {Transaction} tx @returns {Promise<Receipt>} */
  async #submit(tx) {
    let sent = await this.server.sendTransaction(tx);
    for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 5; i++) {
      await sleep(2000);
      sent = await this.server.sendTransaction(tx);
    }
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      const why = /** @type {any} */ (sent).errorResult?.result?.type ?? sent.status;
      throw new Error(`The network did not take the transaction: ${why}`);
    }
    const { hash } = sent;
    // As long as it could still go through, sending it again could do it twice.
    const done = await this.server.pollTransaction(hash, {
      attempts: 2 * (VALID + 10),
      sleepStrategy: () => 500,
    });
    if (done.status === "NOT_FOUND")
      throw new Error(`Transaction ${hash} did not reach the ledger in time.`);
    if (done.status === "FAILED") {
      const events = done.diagnosticEventsXdr ?? [];
      const error = firstError(events);
      const stale = error?.type === "sceStorage" && error.code.name === "scecExceededLimit";
      throw new Refused("The transaction was refused on the ledger.", {
        ...{ hash, stale, code: contractError(events) },
      });
    }
    return {
      hash,
      ledger: done.ledger,
      closedAt: Number(done.createdAt),
      returnValue: done.returnValue,
      value: done.returnValue && scValToNative(done.returnValue),
      fee: BigInt(done.resultXdr.feeCharged),
    };
  }
}

/**
 * The error a failed transaction ended with. The network lists the events of a
 * failure from the first to the last.
 * @param {import("@stellar/stellar-sdk").xdr.DiagnosticEvent[]} events
 */
function firstError(events) {
  for (const { event } of events) {
    const [kind, error] = /** @type {any} */ (event.body).v0.topics;
    if (error?.type === "scvError" && scValToNative(kind) === "error") return error.error;
  }
  return null;
}

/** Its number, if a contract gave it. @param {import("@stellar/stellar-sdk").xdr.DiagnosticEvent[]} events */
export function contractError(events) {
  const error = firstError(events);
  return error?.type === "sceContract" ? Number(error.contractCode) : null;
}

/** How long to wait before each new try, in milliseconds. */
const PAUSES = [500, 1000, 2000, 4000];

/** Tries again when the connection fails, not when the answer is no. @template T @param {() => Promise<T>} ask */
async function retry(ask) {
  for (let tries = 0; ; tries++) {
    try {
      return await ask();
    } catch (e) {
      const status = /** @type {any} */ (e)?.response?.status;
      if (status < 500 && status !== 429) throw e;
      if (tries === PAUSES.length) {
        throw new Error("The network could not be reached.", { cause: e });
      }
      await sleep(PAUSES[tries]);
    }
  }
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
