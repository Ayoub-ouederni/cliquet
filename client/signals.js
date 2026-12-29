// @ts-check
/**
 * What a bot can look at to know that something is wrong. Each signal gives
 * numbers that honest customers cannot bring down fast.
 */
import { nativeToScVal, Operation, scValToNative } from "@stellar/stellar-sdk";
import { balances } from "./token.js";

/** @typedef {import("./network.js").Network} Network */
/** @typedef {{ vault: string | null, value: bigint | number }} Reading `vault` is null for all of them together */
/**
 * @typedef {object} Signal
 * @property {number} drop the alarm rings when a number loses more than this share, such as 0.1
 * @property {(network: Network, vaults: string[]) => Promise<Reading[] | null>} read null if this look tells nothing
 * @property {(peak: Reading["value"], now: Reading["value"]) => string} say what happened, after the name of the vault
 */

/** @param {number} drop */
function checked(drop) {
  if (!(drop > 0 && drop < 1)) throw new Error("The drop is a share, between 0 and 1.");
  return drop;
}

/**
 * The money in the vaults, one by one and all together. It fits a vault that
 * customers never empty in a few minutes.
 * @param {{ token: string, drop: number }} options @returns {Signal}
 */
export function money({ token, drop }) {
  return {
    drop: checked(drop),
    async read(network, vaults) {
      const held = await balances(network, token, vaults);
      const all = held.reduce((a, b) => a + b, 0n);
      const each = vaults.map((vault, i) => ({ vault, value: held[i] }));
      return [...each, { vault: null, value: all }];
    },
    say: (peak, now) =>
      `went from ${peak.toLocaleString("en-US")} to ${now.toLocaleString("en-US")}`,
  };
}

/**
 * What one share of a pool is worth, from what the pool really holds and not
 * from its books. Trades and deposits move the money of a pool a lot. They
 * leave the worth of a share as it is, or raise it by the fee, and so do
 * withdrawals. When it falls, someone is taking the money of the others.
 *
 * For a pool with weights, it is the product of the balances, each to the power
 * of its weight, divided by the number of shares.
 * @param {{ weights: Record<string, number>, supply: string, drop: number }} options by token,
 *   and the function that says how many shares there are
 * @returns {Signal}
 */
export function shares({ weights, supply, drop }) {
  const tokens = Object.keys(weights);
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  if (!Object.values(weights).every((weight) => weight > 0))
    throw new Error("Every token needs a weight, above 0.");
  /** @param {Network} network @param {string} vault */
  const look = async (network, vault) => {
    const owner = nativeToScVal(vault, { type: "address" });
    const ask = (
      /** @type {string} */ contract,
      /** @type {string} */ fn,
      /** @type {any[]} */ args,
    ) => network.simulate(Operation.invokeContractFunction({ contract, function: fn, args }));
    const answers = await Promise.all([
      ask(vault, supply, []),
      ...tokens.map((token) => ask(token, "balance", [owner])),
    ]);
    // Numbers from two ledgers would not go together: a deposit seen only on
    // one side looks like a theft.
    if (answers.some(({ latestLedger }) => latestLedger !== answers[0].latestLedger)) return null;
    const [issued, ...held] = answers.map(({ result }) =>
      Number(scValToNative(/** @type {any} */ (result).retval)),
    );
    const worth = tokens.reduce(
      (product, token, i) => product * held[i] ** (weights[token] / total),
      1,
    );
    return { vault, value: issued > 0 ? worth / issued : 0 };
  };
  return {
    drop: checked(drop),
    async read(network, vaults) {
      const seen = await Promise.all(vaults.map((vault) => look(network, vault)));
      return seen.every((reading) => reading !== null) ? seen : null;
    },
    say: (peak, now) =>
      `lost ${(100 * (1 - Number(now) / Number(peak))).toFixed(2)}% of what a share is worth`,
  };
}
