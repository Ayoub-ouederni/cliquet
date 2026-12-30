// @ts-check
/**
 * A guardian that does not sleep. It looks at the signals it was given and,
 * when one falls too fast, patches the doors, by itself. A program can be
 * trusted with this key because the key can only make a contract refuse: after
 * a false alarm, customers still withdraw and the signers undo the patch.
 */
import { hex, sha256 } from "./cliquet.js";
import { sleep } from "./network.js";

/**
 * @typedef {object} Orders
 * @property {string} tag the fleet
 * @property {string[]} vaults contracts of the fleet to look at
 * @property {import("./signals.js").Signal[]} signals what to look at, from `signals.js`
 * @property {number} window how long to remember the highest number seen, in seconds
 * @property {import("./cliquet.js").Door[]} doors
 * @property {import("./rules.js").Rule} rule
 */

/** After this many looks in a row that told nothing, someone should know. */
const BLIND = 10;

/** @typedef {{ vault: string | null, what: string }} Alarm `vault` is null for all of them together */

export class Watchman {
  /** The code of the fleet, kept at hand to lose no time. @type {Uint8Array} */
  code;

  /**
   * @param {import("./cliquet.js").Cliquet} cliquet
   * @param {import("@stellar/stellar-sdk").Keypair} guardian
   * @param {Orders} orders
   */
  constructor(cliquet, guardian, orders) {
    if (orders.signals.length === 0) throw new Error("Nothing to look at.");
    this.cliquet = cliquet;
    this.guardian = guardian;
    this.orders = orders;
    /** For each signal, what it read. @type {{ time: number, readings: import("./signals.js").Reading[] }[][]} */
    this.seen = orders.signals.map(() => []);
    /** For each signal, how many looks in a row told nothing. */
    this.blind = orders.signals.map(() => 0);
    /** The guard we installed. @type {number | null} */
    this.installed = null;
  }

  /**
   * Tries, without sending anything, all that could go wrong at 3 a.m.: the key,
   * the doors, the vaults, the money for the fee. Then takes a first look, to
   * compare the next ones with.
   * @returns {Promise<{ fee: bigint, purse: bigint }>} in stroops
   */
  async rehearse() {
    const { tag, vaults, doors, rule } = this.orders;
    const { network } = this.cliquet;
    const guardian = this.guardian.publicKey();
    this.code = await network.codeOf(vaults[0]);
    const args = { tag, guardian, code: this.code, doors, rule };
    const [account, ...sims] = await Promise.all([
      network.server.getAccountEntry(guardian),
      ...vaults.map((witness) =>
        this.cliquet.simulate("emergency", { ...args, witness }, guardian),
      ),
    ]);
    const fee = BigInt(sims[0].minResourceFee);
    const purse = BigInt(account.balance);
    if (purse < 2n * fee) throw new Error("The guardian's account cannot pay for a patch.");
    await this.look();
    return { fee, purse };
  }

  /**
   * Looks once. Throws when it has not seen anything for a while.
   * @returns {Promise<Alarm | null>}
   */
  async look() {
    const { vaults, signals, window } = this.orders;
    const { network } = this.cliquet;
    const readings = await Promise.all(signals.map((signal) => signal.read(network, vaults)));
    const time = Date.now();
    for (const [i, now] of readings.entries()) {
      this.blind[i] = now ? 0 : this.blind[i] + 1;
      if (!now) continue;
      const seen = this.seen[i].filter((past) => time - past.time <= window * 1000);
      this.seen[i] = [...seen, { time, readings: now }];
      for (const [j, { vault, value }] of now.entries()) {
        const peak = seen.reduce(
          (max, past) => (past.readings[j].value > max ? past.readings[j].value : max),
          value,
        );
        const lost = Number(peak) - Number(value);
        if (lost > Number(peak) * signals[i].drop)
          return { vault, what: signals[i].say(peak, value) };
      }
    }
    const longest = Math.max(...this.blind);
    if (longest > 0 && longest % BLIND === 0)
      throw new Error(
        `The last ${longest} looks told nothing: the node answers from several ledgers at once.`,
      );
    return null;
  }

  /**
   * Patches the doors, unless our patch is already there.
   * @returns {Promise<import("../client/network.js").Receipt | null>}
   */
  async react() {
    const { tag, vaults, doors, rule } = this.orders;
    if (this.installed !== null) {
      const { guards } = await this.cliquet.read("fleet", { tag });
      if (guards.some((/** @type {any} */ guard) => guard.number === this.installed)) return null;
      this.installed = null;
    }
    // Someone else may have patched the fleet since we read its code.
    const live = await this.cliquet.read("live_code", { tag });
    if (hex(live) !== hex(sha256(this.code))) {
      this.code = await this.cliquet.network.wasmOf(hex(live));
    }
    const receipt = await this.cliquet.emergency(
      this.guardian,
      tag,
      this.code,
      doors,
      rule,
      vaults[0],
    );
    const { guards } = await this.cliquet.read("fleet", { tag });
    this.installed = guards.at(-1).number;
    this.code = await this.cliquet.network.wasmOf(hex(receipt.value));
    return receipt;
  }

  /**
   * Looks and reacts until told to stop. Trouble is reported, and never ends the watch.
   * @param {object} options
   * @param {AbortSignal} options.signal
   * @param {number} [options.every] milliseconds between two looks
   * @param {(alarm: Alarm, receipt: import("../client/network.js").Receipt) => void} options.onPatch
   * @param {(error: Error) => void} options.onTrouble
   */
  async run({ signal, every = 1000, onPatch, onTrouble }) {
    while (!signal.aborted) {
      try {
        const alarm = await this.look();
        const receipt = alarm && (await this.react());
        if (receipt) onPatch(alarm, receipt);
      } catch (e) {
        onTrouble(/** @type {Error} */ (e));
      }
      await sleep(every);
    }
  }
}
