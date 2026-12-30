// @ts-check
/**
 * A night to practise on: the theft of August 2026, on the practice network,
 * with the exact code that was robbed and invented money. It is over when it
 * is handed over. Someone has to find out what happened.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hex, sha256 } from "../client/cliquet.js";
import { Network, TESTNET } from "../client/network.js";
import { artifact } from "../client/node.js";
import { preparePractice } from "../client/practice.js";
import { CLOSE } from "../client/rules.js";
import { openPools, rob, sendTrap, SWAP_DOORS } from "../scripts/stories.mjs";

/** The code of the pool belongs to its authors, so it is not in this repository. */
const COMET = "8abc28913035c07411ed5d134e6bfeab4723d97ddd4d1a22a0605d35c94d1a36";
const KEPT = new URL("../tests/real/comet.wasm", import.meta.url);

const MINUTE = 60;
const DOLLAR = 10_000_000n;

/** The code of the pool, from this computer or from the public test network, and checked. */
export async function cometCode() {
  const right = (/** @type {Uint8Array} */ code) => hex(sha256(code)) === COMET;
  if (existsSync(KEPT)) {
    const code = new Uint8Array(readFileSync(KEPT));
    if (right(code)) return code;
  }
  const code = await new Network(TESTNET).wasmOf(COMET).catch((e) => {
    throw new Error(
      `The code of the robbed pool is not in this repository, because it belongs to its authors. It comes from the test network the first time, and that did not work: ${e.message}`,
    );
  });
  if (!right(code)) throw new Error("The network gave other code than asked.");
  // Next time will not need the network. Not being able to keep it is no trouble.
  try {
    mkdirSync(new URL("./", KEPT), { recursive: true });
    writeFileSync(KEPT, code);
  } catch {}
  return code;
}

/**
 * Plays the night, from four hours ago until now.
 * @param {{ bot?: boolean }} [options] whether a bot was on guard. It had been
 *   told to close trading altogether, and did so after the first round.
 */
export async function august({ bot: onGuard = false } = {}) {
  const code = await cometCode();
  const { network, deployed } = await preparePractice(artifact, 240 * MINUTE);
  const open = await openPools({ net: network, deployed }, code, 3);
  const { cliquet, tag, team, bot, thief, customers } = open;
  const [ann, ben, cleo] = customers;
  const [{ pool }] = open.pools;
  const wait = (/** @type {number} */ minutes) => network.pass(minutes * MINUTE);

  wait(185);
  await pool.swap("usdc", "blnd", 6_000n * DOLLAR, ann);
  wait(8);
  await pool.join(9_000n * DOLLAR, ben);
  wait(6);
  await pool.swap("usdc", "blnd", 2_500n * DOLLAR, cleo);
  wait(7);
  await pool.leave((await pool.held(pool.id, ben)) / 2n, ben);
  wait(9);

  await rob(pool, thief);
  wait(2);
  await sendTrap(network, thief, pool.id);
  if (onGuard) {
    await cliquet.emergency(bot, tag, code, SWAP_DOORS, CLOSE, pool.id);
    wait(5);
  } else {
    wait(2);
    await pool.swap(
      "blnd",
      "usdc",
      (await pool.held(open.pools[0].pool.tokens.blnd, ann)) / 2n,
      ann,
    );
    wait(4);
    await rob(pool, thief);
    wait(2);
    await pool.swap("usdc", "blnd", 1_000n * DOLLAR, cleo);
  }
  wait(3);
  await pool.leave((await pool.held(pool.id, team)) / 20n, team);
  wait(4);
  await pool.leave(await pool.held(pool.id, ben), ben);
  // The clock catches up with the real one.
  network.pass(network.behind);
  return {
    network,
    deployed,
    cliquet,
    code,
    tag,
    pool,
    guardian: bot,
    thief,
    saver: team,
    customers,
  };
}
