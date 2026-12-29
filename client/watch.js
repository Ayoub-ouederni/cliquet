// @ts-check
/**
 * A guardian that does not sleep. It looks at what the vaults hold and, when
 * money leaves too fast, patches the doors it was given, by itself. A program
 * can be trusted with this key because the key can only make a contract refuse:
 * after a false alarm, customers still withdraw and the signers undo the patch.
 */
import { hex, sha256 } from "./cliquet.js";
import { sleep } from "./network.js";
import { balances } from "./token.js";

/**
 * @typedef {object} Orders
 * @property {string} tag the fleet
 * @property {string[]} vaults contracts of the fleet to look at
 * @property {string} token what they hold
 * @property {number} drop the alarm rings when more than this share of a vault leaves, such as 0.1
 * @property {number} window within this many seconds
 * @property {import("./cliquet.js").Door[]} doors
 * @property {import("./cliquet.js").Rule} rule
 */

/** @typedef {{ vault: string | null, peak: bigint, held: bigint }} Alarm `vault` is null for all of them together */

export class Watchman {
  /** The code of the fleet, kept at hand to lose no time. @type {Uint8Array} */
  code;

  /**
   * @param {import("./cliquet.js").Cliquet} cliquet
   * @param {import("@stellar/stellar-sdk").Keypair} guardian
   * @param {Orders} orders
   */
  constructor(cliquet, guardian, orders) {
    if (!(orders.drop > 0 && orders.drop < 1))
      throw new Error("The drop is a share, between 0 and 1.");
    this.cliquet = cliquet;
    this.guardian = guardian;
    this.orders = orders;
    /** @type {{ time: number, held: bigint[] }[]} */
    this.seen = [];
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

  /** Looks once. @returns {Promise<Alarm | null>} */
  async look() {
    const { vaults, token, drop, window } = this.orders;
    const held = await balances(this.cliquet.network, token, vaults);
    const time = Date.now();
    this.seen = this.seen.filter((past) => time - past.time <= window * 1000);
    this.seen.push({ time, held });
    const sum = (/** @type {bigint[]} */ all) => all.reduce((a, b) => a + b, 0n);
    const highest = (/** @type {(held: bigint[]) => bigint} */ of) =>
      this.seen.reduce((max, past) => (of(past.held) > max ? of(past.held) : max), 0n);
    const alarms = [
      ...vaults.map((vault, i) => ({ vault, peak: highest((all) => all[i]), held: held[i] })),
      { vault: null, peak: highest(sum), held: sum(held) },
    ];
    const share = BigInt(Math.round(drop * 10_000));
    return alarms.find(({ peak, held }) => (peak - held) * 10_000n > peak * share) ?? null;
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
